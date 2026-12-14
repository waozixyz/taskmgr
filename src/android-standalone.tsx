import { standaloneView } from "./android";
import { systemTheme } from "ziran/mui/system";
import "ziran/mui/palette.css";
import "ziran/mui/foundation.css";
import "ziran/mui/typography.css";
import "ziran/mui/controls.css";

const theme = systemTheme();
export default (
  <window title="Task Manager" w={400} h={700}>
    <div
      className={theme.className()}
      style={theme.style()}
      onFrame={(time) => theme.frame(time)}
    >
      {standaloneView()}
    </div>
  </window>
);
