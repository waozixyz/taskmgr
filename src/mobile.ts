import { parseJson, service } from "ziran";
import { NativeModules, TurboModuleRegistry } from "react-native";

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

interface TaskManagerModule {
  applications: () => LauncherApp[] | undefined;
  sample: (refresh?: boolean) => MobileSample | undefined;
  end: (id: string) => boolean;
  open: (id: string) => boolean;
  settings: (id: string) => boolean;
}

const request = service("taskmgr");

function read(command: string): unknown {
  const source = request(command);
  if (source === undefined) {
    return undefined;
  }
  const decoded = parseJson(source);
  return decoded.ok ? decoded.value : undefined;
}

NativeModules.TaskManager = {
  applications: () => read("apps") as LauncherApp[] | undefined,
  end: (id: string) => request("end\t" + id) === "ok",
  sample: (refresh = false) =>
    read(refresh ? "refresh" : "sample") as MobileSample | undefined,
  open: (id: string) => request("open\t" + id) === "ok",
  settings: (id: string) => request("settings\t" + id) === "ok"
};
export const monitor =
  TurboModuleRegistry.getEnforcing<TaskManagerModule>("TaskManager");
