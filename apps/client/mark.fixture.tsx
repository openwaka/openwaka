import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";

import { Mark, Wordmark, type Mood } from "./src/mark";

const MOODS: Mood[] = ["done", "working", "needs", "problem", "paused"];
const mood = signal<Mood>("done");

/** Setall's mark, whose mood changes with a press. */
mount(() => (
  <View class="flex-1 gap-4 p-4">
    <Mark size={40} mood={mood()} label={mood() === "done" ? undefined : `Now ${mood()}`} />
    <Wordmark width={120} />
    <Each of={MOODS}>{(next) => <Button testID={next()} onPress={() => mood.set(next())}><Text>{next()}</Text></Button>}</Each>
  </View>
));
