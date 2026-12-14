import { AppRegistry, renderApplication, useWindowDimensions } from "react-native";
import { monitor } from "./monitor";
import { TaskManager } from "./TaskManager";
import "./android.css";

let standalone = false;
let tick: (() => boolean) | undefined;

function subscribe(callback: () => boolean) {
  tick = callback;
  return () => {
    if (tick === callback) {
      tick = undefined;
    }
  };
}

function TaskRoot() {
  const area = useWindowDimensions();
  return (
    <main
      id="taskmgr-root"
      style={"height:" + area.height + "px"}
      onFrame={() => (tick ? tick() : false)}
    >
      <TaskManager
        width={area.width}
        standalone={standalone}
        monitor={monitor}
        subscribe={subscribe}
      />
    </main>
  );
}

AppRegistry.registerComponent("TaskManager", () => TaskRoot);
AppRegistry.runApplication("TaskManager", { rootTag: 1 });

export function standaloneView() {
  standalone = true;
  return hostedView();
}

export function hostedView() {
  return renderApplication(1);
}
