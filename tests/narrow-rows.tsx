import { bounds, print, signal, viewport } from "ziran";
import type { Element } from "ziran";
import { processLine } from "../src/app";
import "ziran/mui/palette.css";
import "ziran/mui/foundation.css";
import "ziran/mui/typography.css";
import "ziran/mui/controls.css";

/*
 * Rows fit the window. Resize the window or change its width to check others:
 *   ziran run tests/narrow-rows.tsx
 */
const names = ["init", "a-process-with-a-very-long-name-that-cannot-fit-anywhere"];
const member = { cpu: 0, memory: 0, seconds: 0 };
const frames = signal(0);

interface Node {
  props: Record<string, unknown>;
  children?: unknown[];
}

function row(name: string, members: number) {
  const list = [];
  for (let i = 0; i < members; i++) {
    list.push({ ...member, pid: i + 1, name, started: 0 });
  }
  return {
    id: name,
    name,
    pid: 4194304,
    cpu: 3199.9,
    memory: 1023.9 * 1024,
    seconds: 359999,
    members: list
  };
}

/** Name every cell after its class, so the test can measure it. */
function tag(value: unknown, prefix: string): void {
  if (typeof value !== "object" || value === null) {
    return;
  }
  const node = value as Node;
  const name = node.props?.className;
  if (typeof name === "string") {
    node.props.id = `${prefix}-${name}`;
  }
  for (const child of node.children ?? []) {
    tag(child, prefix);
  }
}

function line(name: string, members: number, prefix: string): Element {
  const element = processLine(row(name, members) as never, false);
  tag(element, prefix);
  return element as Element;
}

function verify(): boolean {
  if (++frames.value !== 6) {
    return true;
  }
  const width = viewport().width;
  const problems: string[] = [];
  for (const prefix of ["short", "long"]) {
    const outer = bounds(`${prefix}-line`)!;
    const name = bounds(`${prefix}-taskmgr-row-name`)!;
    if (name.width < (width < 330 ? 90 : 110)) {
      problems.push(`${prefix} name has only ${name.width}px`);
    }
    const label = bounds(`${prefix}-taskmgr-label`)!;
    if (label.height > 28 || label.x > name.x + 2 || label.width > name.width) {
      problems.push(
        `${prefix} label ${JSON.stringify(label)} in ${JSON.stringify(name)}`
      );
    }
    let right = name.x + name.width;
    for (const cell of ["pid", "cpu", "seconds", "memory"]) {
      const box = bounds(`${prefix}-taskmgr-${cell}`);
      const text = bounds(`text-${cell}`)!;
      const wanted = width > (cell === "seconds" ? 480 : cell === "pid" ? 380 : 0);
      const shown = box !== undefined && box.width > 0;
      if (shown !== wanted) {
        problems.push(`${cell} shown=${shown}`);
      } else if (shown) {
        if (box!.height > 24 || text.width > box!.width || box!.x < right) {
          problems.push(`${prefix} ${cell} ${JSON.stringify(box)} text ${text.width}`);
        }
        right = box!.x + box!.width;
      }
    }
    if (right > outer.x + outer.width) {
      problems.push(`${prefix} row overflows`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`${width}: ${problems.join("; ")}`);
  }
  print(`PASS rows at ${width}`);
  return false;
}

export default (
  <window title="Task Manager rows" w={400} h={300}>
    <main className="mui mui-light" onFrame={verify}>
      <div className="taskmgr" style="height:120px">
        <div id="short-line">{line(names[0], 12, "short")}</div>
        <div id="long-line">{line(names[1], 1, "long")}</div>
      </div>
      <div style="display:flex;gap:4px;white-space:nowrap;font-size:14px">
        <span id="text-pid">4194304</span>
        <span id="text-cpu">3199.9%</span>
        <span id="text-seconds">99:59:59</span>
        <span id="text-memory">1023.9 MB</span>
      </div>
    </main>
  </window>
);
