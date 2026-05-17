const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";

export function banner(title: string) {
  console.log("");
  console.log(`${BOLD}${CYAN}━━ ${title} ━━${RESET}`);
}

export function step(n: number, title: string) {
  console.log("");
  console.log(`${BOLD}Step ${n}: ${title}${RESET}`);
}

export function ok(message: string) {
  console.log(`${GREEN}  ✓ ${message}${RESET}`);
}

export function fail(message: string) {
  console.log(`${RED}  ✗ ${message}${RESET}`);
}

export function info(message: string) {
  console.log(`${DIM}  > ${message}${RESET}`);
}

export function kv(label: string, value: string) {
  console.log(`  ${label.padEnd(22)} ${value}`);
}
