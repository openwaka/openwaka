import { readFile } from "eve/tools/read_file";

import { withWorkspace, workspacePath } from "../lib/workspace";

export default withWorkspace(readFile, (input, directory, team) => ({
  ...input,
  filePath: workspacePath(input.filePath, directory, team),
}));
