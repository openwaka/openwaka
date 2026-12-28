import { editFile } from "eve/tools/edit_file";

import { withWorkspace, workspacePath } from "../lib/workspace";

export default withWorkspace(editFile, (input, directory, team) => ({
  ...input,
  path: workspacePath(input.path, directory, team),
}), (input) => [input.path]);
