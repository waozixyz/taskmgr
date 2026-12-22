import { parseJson, service } from "ziran";
import { NativeModules, TurboModuleRegistry } from "react-native";

import { createMonitor } from "./mobile";
import type { TaskManagerModule } from "./mobile";

NativeModules.TaskManager = createMonitor(service("taskmgr"), (source) => {
  const decoded = parseJson(source);
  return decoded.ok ? decoded.value : undefined;
});
export const monitor = TurboModuleRegistry.getEnforcing(
  "TaskManager"
) as TaskManagerModule;
