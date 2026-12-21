import type { PeopleMenuRow } from "@paperboatlab/ui";
import type { Presence } from "../shared/types.ts";

export function peopleRows(people: Presence[]): PeopleMenuRow[] {
  const others = people.map((person) => person.name);
  return people.map(({ actor, name, color, state, note, since }, index) => {
    const personId = actor === undefined ? JSON.stringify(["name", name]) : JSON.stringify(["actor", actor]);
    const where = note ?? "In the hub";
    const place =
      state === "lost"
        ? "Disconnected" +
          (since ? " since " + new Date(since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "") +
          " · " +
          where
        : where;
    return {
      key: JSON.stringify([personId, note ?? null, state, since ?? null, index]),
      personId,
      disc: { id: personId, name, color, state, others, label: name + " · " + place },
      place,
      path: note,
    };
  });
}
