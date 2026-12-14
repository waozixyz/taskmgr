export interface Process {
  pid: number;
  parent: number;
  start: string;
  cpu: number;
  seconds: number;
  memory: number;
  threads: number;
  name: string;
}

export interface Application {
  id: string;
  pid: number;
  name: string;
}

export interface Graphics {
  id: string;
  busy: number | undefined;
  memory: number;
  total: number;
}

export interface Snapshot {
  cpu: number;
  kernel: number;
  memory: number;
  total: number;
  swap: number;
  swapTotal: number;
  commit: number;
  commitLimit: number;
  kernelPaged: number;
  kernelNonpaged: number;
  cache: number;
  cores: number;
  count: number;
  host: number;
  processes: Process[];
  windows: Application[];
  windowsAvailable: boolean;
  graphics: Graphics[];
  gpuShares: boolean;
  gpu: Record<string, number>;
}

export interface Row {
  id: string;
  name: string;
  pid: number;
  cpu: number;
  memory: number;
  seconds: number;
  members: Process[];
}

export function parseSnapshot(source: string): Snapshot | undefined {
  const lines = source.split("\n");
  const header = lines[0].split("\t");
  if (header[0] !== "ok" || header.length !== 10) {
    return undefined;
  }
  const sample: Snapshot = {
    cpu: Number(header[1]),
    kernel: Number(header[2]),
    memory: Number(header[3]),
    total: Number(header[4]),
    swap: Number(header[5]),
    swapTotal: Number(header[6]),
    commit: 0,
    commitLimit: 0,
    kernelPaged: 0,
    kernelNonpaged: 0,
    cache: 0,
    cores: Number(header[7]),
    count: Number(header[8]),
    host: Number(header[9]),
    processes: [],
    windows: [],
    windowsAvailable: false,
    graphics: [],
    gpuShares: false,
    gpu: {}
  };
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split("\t");
    if (row[0] === "p" && row.length === 9) {
      sample.processes.push({
        pid: Number(row[1]),
        parent: Number(row[2]),
        start: row[3],
        cpu: Number(row[4]),
        seconds: Number(row[5]),
        memory: Number(row[6]),
        threads: Number(row[7]),
        name: row[8]
      });
    } else if (row[0] === "w" && row.length === 4) {
      sample.windows.push({ id: row[1], pid: Number(row[2]), name: row[3] });
    } else if (row[0] === "gpu" && row.length === 5) {
      sample.graphics.push({
        id: row[1],
        busy: row[2] === "" ? undefined : Number(row[2]),
        memory: Number(row[3]),
        total: Number(row[4])
      });
    } else if (row[0] === "m" && row.length === 6) {
      sample.commit = Number(row[1]);
      sample.commitLimit = Number(row[2]);
      sample.kernelPaged = Number(row[3]);
      sample.kernelNonpaged = Number(row[4]);
      sample.cache = Number(row[5]);
    } else if (row[0] === "windows") {
      sample.windowsAvailable = true;
    } else if (row[0] === "gshares") {
      sample.gpuShares = true;
    } else if (row[0] === "g" && row.length === 3) {
      sample.gpu[row[1]] = (sample.gpu[row[1]] ?? 0) + Number(row[2]);
    }
  }
  return sample;
}

export function gpuShare(sample: Snapshot, pid: number, members: Process[]): number {
  let total = sample.gpu[String(pid)] ?? 0;
  for (let i = 0; i < members.length; i++) {
    total += sample.gpu[String(members[i].pid)] ?? 0;
  }
  return total;
}

export function processId(row: Process): string {
  return `${row.pid}:${row.start}`;
}

export type Column = "name" | "pid" | "cpu" | "seconds" | "memory";

export function isCodex(name: string): boolean {
  return name.length >= 5 && name.slice(0, 5).toUpperCase() === "CODEX";
}

export function groupName(name: string): string {
  return isCodex(name) ? "codex" : name.toUpperCase();
}

export function rowsFor(input: Process[], query: string, grouped: boolean): Row[] {
  const lookup: Record<string, Row> = {};
  const rows: Row[] = [];
  const filter = query.trim().toUpperCase();
  for (let i = 0; i < input.length; i++) {
    const process = input[i];
    if (
      filter !== "" &&
      !process.name.toUpperCase().includes(filter) &&
      !String(process.pid).includes(filter)
    ) {
      continue;
    }
    const id = grouped ? `image:${groupName(process.name)}` : processId(process);
    const row = lookup[id];
    if (row !== undefined) {
      row.members.push(process);
      row.memory += process.memory;
      row.seconds += process.seconds;
      row.cpu += process.cpu;
    } else {
      const next: Row = {
        id,
        name: grouped && isCodex(process.name) ? "codex" : process.name,
        pid: process.pid,
        cpu: process.cpu,
        memory: process.memory,
        seconds: process.seconds,
        members: [process]
      };
      rows.push(next);
      lookup[id] = next;
    }
  }
  return rows;
}

export function orderRows(rows: Row[], by: Column, descending: boolean): Row[] {
  function compare(left: Row, right: Row): number {
    const ordering =
      by === "name"
        ? left.name < right.name
          ? -1
          : left.name > right.name
            ? 1
            : 0
        : left[by] - right[by];
    return ordering === 0 ? left.pid - right.pid : descending ? -ordering : ordering;
  }

  return mergeRows(rows, compare);
}

export function mergeRows<T>(rows: T[], compare: (left: T, right: T) => number): T[] {
  for (let span = 1; span < rows.length; span *= 2) {
    const ordered: T[] = [];
    for (let start = 0; start < rows.length; start += span * 2) {
      const middle = Math.min(start + span, rows.length);
      const end = Math.min(start + span * 2, rows.length);
      let left = start;
      let right = middle;
      while (left < middle || right < end) {
        if (left < middle && (right >= end || compare(rows[left], rows[right]) <= 0)) {
          ordered.push(rows[left++]);
        } else {
          ordered.push(rows[right++]);
        }
      }
    }
    rows = ordered;
  }
  return rows;
}

export function descendants(processes: Process[], pid: number): Process[] {
  if (pid <= 0) {
    return [];
  }
  const members: Process[] = [];
  const children: Record<string, Process[]> = {};
  for (let i = 0; i < processes.length; i++) {
    const process = processes[i];
    const siblings = children[String(process.parent)];
    if (siblings === undefined) {
      children[String(process.parent)] = [process];
    } else {
      siblings.push(process);
    }
  }
  const pending = [pid];
  for (let i = 0; i < pending.length; i++) {
    const current = pending[i];
    const next = children[String(current)];
    if (next !== undefined) {
      for (let j = 0; j < next.length; j++) {
        members.push(next[j]);
        pending.push(next[j].pid);
      }
      // A parent may exit and its PID may be reused during sampling.
      children[String(current)] = [];
    }
  }
  return members;
}

export function windowMembers(
  processes: Process[],
  windows: Application[],
  pid: number
): Process[] {
  if (pid <= 0) {
    return [];
  }
  const owners: Record<string, boolean> = {};
  for (let i = 0; i < windows.length; i++) {
    if (windows[i].pid > 0 && windows[i].pid !== pid) {
      owners[String(windows[i].pid)] = true;
    }
  }
  const children: Record<string, Process[]> = {};
  for (let i = 0; i < processes.length; i++) {
    const process = processes[i];
    const siblings = children[String(process.parent)];
    if (siblings === undefined) {
      children[String(process.parent)] = [process];
    } else {
      siblings.push(process);
    }
  }
  const members: Process[] = [];
  const pending = [pid];
  for (let i = 0; i < pending.length; i++) {
    const next = children[String(pending[i])];
    if (next !== undefined) {
      for (let j = 0; j < next.length; j++) {
        if (!owners[String(next[j].pid)]) {
          members.push(next[j]);
          pending.push(next[j].pid);
        }
      }
      children[String(pending[i])] = [];
    }
  }
  return members;
}

export function fixed(value: number, precision = 1): string {
  const factor = precision === 2 ? 100 : 10;
  const rounded = Math.round(value * factor);
  const fraction = rounded % factor;
  return `${Math.floor(rounded / factor)}.${precision === 2 && fraction < 10 ? "0" : ""}${fraction}`;
}

const units = [" B", " KB", " MB", " GB", " TB"];

export function bytesText(bytes: number): string {
  let scaled = bytes;
  let index = 0;
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index++;
  }
  return (index === 0 ? String(Math.round(scaled)) : fixed(scaled)) + units[index];
}

export function memoryText(kib: number): string {
  return bytesText(kib * 1024);
}

export function timeText(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${Math.floor(minutes / 60)}:${minutes % 60 < 10 ? "0" : ""}${minutes % 60}:${rest < 10 ? "0" : ""}${rest}`;
}
