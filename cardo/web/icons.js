const paths = {
  reset:'M3 12a9 9 0 1 0 2-5.7L3 9m0-6v6h6',
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18',
  close:'M6 6l12 12M18 6 6 18', plus:'M12 5v14M5 12h14', right:'m9 6 6 6-6 6',
  arrow:'M4 12h16m-6-6 6 6-6 6', forward:'m4 6 6 6-6 6m10-12 6 6-6 6',
  eye:'M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  hidden:'m3 3 18 18M10 5q7-2 12 7l-3 4M6 6l-4 6q6 10 14 6M9 9a4 4 0 0 0 6 6',
  wave:'M5 10q1 2 0 4m4-7q3 5 0 10m4-13q5 8 0 16m4-19q7 11 0 22',
  check:'m4 12 5 5L20 6', shield:'M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8 12l3 3 5-6',
  pause:'M8 5v14m8-14v14', play:'M6 4v16l13-8Z', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  up:'M6 18 18 6M6 6h12v12', down:'M6 6l12 12M6 18h12V6',
  wallet:'M19 8V5H5a2 2 0 0 0-2 2v11q0 2 2 2h16V9H5Q3 9 3 7m18 6h-6v3h6',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.5',
  card:'M5 5h14q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M6 15h3'
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;

export const wordmark = '<span class="wordmark">Cardo</span>';
export function mark(id) {
  const initial = typeof id==='string' && /^[a-z]/i.test(id) ? id[0].toUpperCase() : '•';
  return '<svg class="mark" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="12" fill="#e7edff"/><text x="20" y="27" text-anchor="middle" font-size="20" font-weight="700" fill="#173e92">' + initial + '</text></svg>';
}
export const chatgpt = '<span class="gpt">'+mark('chatgpt')+'</span>';
