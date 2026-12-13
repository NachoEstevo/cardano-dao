# Cardo website

[The valley landing](a-sala-oscura/README.md) builds independently with Vite. The production build has no local app address. The local presenters supply the correct link at startup.

| From the repository root | Destination |
| --- | --- |
| `just -f cardo/justfile present` | Full trial with personal and company accounts |
| `just -f cardo/justfile preprod` | Personal estimate and a read-only Preprod check |

Open [the landing](http://127.0.0.1:4301/). For trial prerequisites and credential-free checks see [Start here](../START_HERE.md).
