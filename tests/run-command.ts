import { print, service } from "ziran";

const request = service("taskmgr");

function expect(command: string, reply: string): void {
  const result = request(`run\t${command}`);
  if (result !== reply) {
    throw new Error(`${command}: expected "${reply}", got "${result}"`);
  }
}

/** Run with: ziran run tests/run-command.ts */
export function main() {
  expect("true", "ok");
  expect("true 'one argument'", "ok");
  expect("true && true", "ok");
  expect("NAME=value true", "ok");
  expect("cd / && true", "ok");
  expect(
    "taskmgr-no-such-command --flag",
    "Could not start taskmgr-no-such-command: command not found"
  );
  expect("/dev/null", "Could not start /dev/null: permission denied");
  expect(
    "taskmgr-no-such-command | cat",
    "Could not start taskmgr-no-such-command: command not found or not executable"
  );
  expect(
    "NAME=value taskmgr-no-such-command",
    "Could not start taskmgr-no-such-command: command not found or not executable"
  );
  expect("true 'open", "Could not start true 'open: invalid shell syntax");
  expect("true && (", "Could not start true && (: invalid shell syntax");
  print("PASS commands report success only after starting");
}
