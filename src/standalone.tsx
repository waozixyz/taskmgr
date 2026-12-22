import { systemTheme } from "ziran/mui/system";
import { hostedView, runStandalone } from "./app";
import "ziran/mui/palette.css";
import "ziran/mui/foundation.css";
import "ziran/mui/typography.css";
import "ziran/mui/controls.css";
import "ziran/mui/surfaces.css";
import "ziran/mui/navigation.css";
import "ziran/mui/platform.css";

runStandalone();
const appearance = systemTheme();

export default (
  <window title="Task Manager" w={400} h={480}>
    <div
      className={appearance.className()}
      style={appearance.style()}
      onFrame={(time: number) => appearance.frame(time)}
    >
      {hostedView()}
    </div>
  </window>
);
