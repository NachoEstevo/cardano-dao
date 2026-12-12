// From on-chain: aiken build && node tests/budget/check.cjs
// Wallet witnesses and the integrity hash reserve their full wire widths.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  Cbor, CborArray, CborBytes, CborMap, CborSimple, CborTag, CborUInt,
} = require("@harmoniclabs/cbor");

const aiken = process.env.AIKEN || "aiken";
const root = path.resolve(__dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "campaign-budget-"));
const fixturePolicy = Buffer.alloc(28, 0xaa);
const samples = [
  "Last Contribute", "Third Pay", "Last Pay", "Due Refund", "Early Refund",
  "Due Refund before Pay", "Early Refund before Pay",
];

const uint = n => new CborUInt(n);
const bytes = b => new CborBytes(b);
const array = a => new CborArray(a);
const map = entries => new CborMap(entries.map(([k, v]) => ({ k: uint(k), v })));
const set = a => new CborTag(258, array(a));
const encode = value => Buffer.from(Cbor.encode(value).toBuffer());
const nested = value => new CborTag(24, bytes(encode(value)));
const fields = data => data.data.array;
const variant = data => Number(data.tag - 121n);
const file = name => path.join(temp, name);

function command(...args) {
  return execFileSync(aiken, args, { cwd: root, encoding: "utf8", windowsHide: true });
}

function campaignValidator(blueprint) {
  const { validators } = JSON.parse(fs.readFileSync(blueprint));
  const campaign = validators.filter(v => v.title.startsWith("campaign.campaign."));
  assert.deepEqual(campaign.map(v => v.title).sort(),
    ["campaign.campaign.else", "campaign.campaign.mint", "campaign.campaign.spend"]);
  assert.equal(new Set(campaign.map(v => v.hash)).size, 1);
  return campaign.find(v => v.title === "campaign.campaign.spend");
}

function applyScript() {
  const apply = ["blueprint", "apply", "-m", "campaign", "-v", "campaign"];
  command(...apply, "581c" + "bb".repeat(28), "-o", file("one.json"));
  command(...apply, "5820" + "73".repeat(32), "-i", file("one.json"), "-o", file("two.json"));
  const { hash, compiledCode } = campaignValidator(file("two.json"));
  return { hash: bytes(Buffer.from(hash, "hex")),
    script: bytes(Buffer.from(compiledCode, "hex")) };
}

function applied(hash, script) {
  return Buffer.from(hash.bytes).equals(fixturePolicy) ? script.hash : hash;
}

function policies(entries, script) {
  return new CborMap(entries.map(({ k, v }) => ({ k: applied(k, script), v })));
}

function address(data, script) {
  const [pay, stake] = fields(data);
  const payment = variant(pay);
  const hash = payment === 1 ? applied(fields(pay)[0], script) : fields(pay)[0];
  if (variant(stake) === 1) {
    return bytes(Buffer.concat([Buffer.of((6 + payment) << 4), hash.bytes]));
  }
  const delegation = fields(fields(stake)[0])[0];
  return bytes(Buffer.concat([Buffer.of((payment + 2 * variant(delegation)) << 4),
    hash.bytes, fields(delegation)[0].bytes]));
}

function output(data, script) {
  const [addr, value, datum, refScript] = fields(data);
  const [ada, ...tokens] = value.map;
  assert.equal(ada.k.bytes.length, 0);
  const coin = ada.v.map[0].v;
  const amount = tokens.length ? array([coin, policies(tokens, script)]) : coin;
  const entries = [[0, address(addr, script)], [1, amount]];
  if (variant(datum) === 2) entries.push([2, array([uint(1), nested(fields(datum)[0])])]);
  if (variant(refScript) === 0) {
    assert.deepEqual(Buffer.from(fields(refScript)[0].bytes), fixturePolicy);
    entries.push([3, nested(array([uint(3), script.script]))]);
  }
  return map(entries);
}

function envelope(tx, script, units) {
  const [inputs, references, outputs, fee, mint, , , range, signers, redeemers] = fields(tx);
  const inputRefs = xs => xs.array.map(i => array(fields(fields(i)[0])));
  const collateral = array([fields(fields(inputs.array[0])[0])[0], uint(4)]);
  const lastOutput = outputs.array.at(-1);
  const collateralAt = amount => map([[0, address(fields(lastOutput)[0], script)], [1, uint(amount)]]);
  const slot = bound => {
    const limit = fields(bound)[0];
    return variant(limit) === 1 ? fields(limit)[0].num / 1000n : null;
  };
  const [lower, upper] = fields(range).map(slot);
  const body = [[0, set(inputRefs(inputs))], [1, array(outputs.array.map(o => output(o, script)))],
    [2, fee], [3, uint(upper ?? lower + 1n)], [8, uint(lower ?? upper - 1n)],
    [11, bytes(Buffer.alloc(32))], [13, set([collateral])],
    [16, collateralAt(7_000_000)], [17, uint(3_000_000)], [18, set(inputRefs(references))]];
  if (mint.map.length) body.push([9, policies(mint.map, script)]);
  if (signers.array.length) body.push([14, set(signers.array)]);
  body.sort(([a], [b]) => a - b);

  const witnesses = Array.from({ length: signers.array.length + 1 }, (_, i) =>
    array([bytes(Buffer.alloc(32, i + 1)), bytes(Buffer.alloc(64, i + 1))]));
  const actions = new CborMap(redeemers.map.map(({ k, v }, i) => {
    const tag = variant(k) === 1 ? 0 : 1; // Ledger tags order Spend before Mint.
    const { mem, cpu } = units[i];
    return { k: array([uint(tag), uint(0)]), v: array([v, array([uint(mem), uint(cpu)])]) };
  }));
  const wire = array([map(body), map([[0, set(witnesses)], [5, actions]]),
    new CborSimple(true), new CborSimple(null)]);
  const resolved = [...inputs.array, ...references.array].map(i => output(fields(i)[1], script));
  return {
    tx: encode(wire),
    inputs: encode(array([...inputRefs(inputs), ...inputRefs(references), collateral])),
    outputs: encode(array([...resolved, collateralAt(10_000_000)])),
  };
}

function simulate(wire) {
  for (const [name, buffer] of Object.entries(wire)) fs.writeFileSync(file(name), buffer);
  return JSON.parse(command("tx", "simulate", "-c", "--zero-time", "0", "--zero-slot", "0",
    file("tx"), file("inputs"), file("outputs")));
}

function checkBudget(sample, tx, script, count) {
  assert.equal(fields(tx)[9].map.length, count);
  const units = simulate(envelope(tx, script, Array(count).fill({ mem: 0, cpu: 0 })));
  assert.equal(units.length, count);
  const wire = envelope(tx, script, units);
  assert.deepEqual(simulate(wire), units);
  const mem = units.reduce((sum, r) => sum + r.mem, 0);
  const cpu = units.reduce((sum, r) => sum + r.cpu, 0);
  console.log(JSON.stringify({ sample, units, mem, cpu, bytes: wire.tx.length }));
  assert(mem <= 12_250_000, `${sample} exceeds memory budget`);
  assert(cpu <= 7_000_000_000, `${sample} exceeds CPU budget`);
  assert(wire.tx.length <= 11_468, `${sample} exceeds transaction size budget`);
}

function reserveCheck(script) {
  const fixture = JSON.parse(command("export", "-m", "campaign/largest", "-n", "reserve_example", "-t", "silent"));
  fs.writeFileSync(file("reserve.hex"), fixture.compiledCode);
  function example(reserve) {
    const { result } = JSON.parse(command("uplc", "eval", "-c", file("reserve.hex"),
      "(con data (I " + reserve + "))"));
    return Cbor.parse(result.match(/#([0-9a-f]+)/)[1]).array;
  }
  function amount(box) {
    const size = encode(output(box, script)).length;
    return { size, minimum: 4310 * (160 + size), coin: Number(fields(box)[1].map[0].v.map[0].v.num) };
  }
  const reserve = 8_064_010;
  const [creation, longPay, shortPay, refund] = example(reserve);
  const created = amount(creation), long = amount(longPay), short = amount(shortPay);
  assert.equal(created.coin, created.minimum);
  assert.equal(long.coin, reserve + 2_000_000);
  assert.equal(short.coin, long.coin);
  assert(short.coin >= short.minimum && long.coin < long.minimum);

  const sufficient = reserve + long.minimum - long.coin;
  const funded = amount(example(sufficient)[1]);
  assert.equal(funded.coin, funded.minimum);

  const input = amount(fields(fields(refund)[0].array[0])[1]);
  const payouts = fields(refund)[2].array.map(amount);
  assert(input.coin >= input.minimum);
  assert.equal(payouts[0].coin, reserve);
  assert.equal(payouts[1].coin, 4_000_000);
  assert.equal(payouts[0].coin + payouts[1].coin, input.coin);
  assert(payouts.every(p => p.coin >= p.minimum));
  assert.equal(fields(refund)[8].array.length, 0);
  checkBudget("Due Refund at minimum reserve", refund, script, 2);
  console.log(JSON.stringify({ oneUnitReserve: reserve, created, long, short, sufficient, input, payouts }));
}

function check() {
  const script = applyScript();
  const exported = JSON.parse(command("export", "-m", "campaign/largest", "-n", "transaction_cbor", "-t", "silent"));
  fs.writeFileSync(file("fixtures.hex"), exported.compiledCode);
  const campaign = campaignValidator(path.join(root, "plutus.json"));
  console.log(JSON.stringify({ blueprintBytes: campaign.compiledCode.length / 2,
    appliedBytes: script.script.bytes.length, flatBytes: Cbor.parse(script.script.bytes).bytes.length }));
  for (const [index, sample] of samples.entries()) {
    const { result } = JSON.parse(command("uplc", "eval", "-c", file("fixtures.hex"),
      "(con data (Constr " + index + " []))"));
    const tx = Cbor.parse(result.match(/#([0-9a-f]+)/)[1]);
    checkBudget(sample, tx, script, index < 2 ? 1 : 2);
  }
  reserveCheck(script);
}

try {
  check();
} finally {
  for (const name of fs.readdirSync(temp)) fs.unlinkSync(file(name));
  fs.rmdirSync(temp);
}
