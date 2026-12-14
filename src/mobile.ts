export interface LauncherApp {
  id: string;
  name: string;
}

export interface RunningProcess {
  id: number;
  name: string;
  state: string;
  label?: string;
  memory?: number;
}

export interface MobileSample {
  packageName: string;
  inspection: boolean;
  reading: boolean;
  error?: string;
  canEnd: boolean;
  sampleTime?: number;
  total: number;
  free: number;
  low: boolean;
  storage: number;
  available: number;
  cores: number;
  uptime: number;
  pid: number;
  pss?: number;
  cpuTime: number;
  cpu?: number;
  processes: RunningProcess[];
}

export interface TaskManagerModule {
  applications: (refresh?: boolean) => LauncherApp[] | "pending" | undefined;
  sample: (refresh?: boolean) => MobileSample | undefined;
  end: (id: string) => boolean;
  open: (id: string) => boolean;
  settings: (id: string) => boolean;
}

export function createMonitor(
  request: (command: string) => string | undefined,
  decode: (source: string) => unknown
): TaskManagerModule {
  function read(command: string) {
    const source = request(command);
    return source === undefined ? undefined : decode(source);
  }
  return {
    applications: (refresh = true): LauncherApp[] | "pending" | undefined => {
      const source = request(refresh ? "apps" : "apps.poll");
      if (source === "pending") {
        return "pending";
      }
      if (source === undefined) {
        return undefined;
      }
      return decode(source) as LauncherApp[] | undefined;
    },
    end: (id: string) => request("end\t" + id) === "ok",
    sample: (refresh = false) =>
      read(refresh ? "refresh" : "sample") as MobileSample | undefined,
    open: (id: string) => request("open\t" + id) === "ok",
    settings: (id: string) => request("settings\t" + id) === "ok"
  };
}
