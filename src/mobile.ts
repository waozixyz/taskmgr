import { parseJson, service } from "ziran";
import { NativeModules, TurboModuleRegistry } from "react-native";

export interface LauncherApp {
  id: string;
  name: string;
}

export interface MobileSample {
  total: number;
  free: number;
  low: boolean;
  storage: number;
  available: number;
  cores: number;
  uptime: number;
  pid: number;
  pss: number;
  cpuTime: number;
  cpu?: number;
  processes: { id: number; name: string; foreground: boolean }[];
}

interface TaskManagerModule {
  applications: () => LauncherApp[] | undefined;
  sample: () => MobileSample | undefined;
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
  sample: () => read("sample") as MobileSample | undefined,
  open: (id: string) => request("open\t" + id) === "ok",
  settings: (id: string) => request("settings\t" + id) === "ok"
};
export const monitor =
  TurboModuleRegistry.getEnforcing<TaskManagerModule>("TaskManager");
