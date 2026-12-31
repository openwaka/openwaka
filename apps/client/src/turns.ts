/** Does one thing after another, whatever became of those before it. */
export function createTurns() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(act: () => Promise<T>): Promise<T> => {
    const turn = last.then(act);
    last = turn.catch(() => null);
    return turn;
  };
}

/**
 * NSH holds the data of files up to 64 MB at a time, of those that the app reads and those that it writes together, and refuses the rest.
 * One large file may use that up. So whatever reads or writes a file waits here for the one before it.
 */
export const oneFile = createTurns();
