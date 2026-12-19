// The bar has one initial per person. The menu lists each open note so any of them can be followed.
import { MenuKey, PersonDisc } from "@paperboatlab/ui";
import type { Presence } from "../shared/types.ts";

export function discs(people: Presence[]) {
  const others = people.map((p) => p.name);
  return people.map(({ actor, name, color, state, note, since }) => {
    const where = note ?? "In the hub";
    const place =
      state === "lost"
        ? "Disconnected" +
          (since ? " since " + new Date(since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "") +
          " · " +
          where
        : where;
    return { note, place, disc: { id: actor, name, color, state, others, label: name + " · " + place } };
  });
}

export function People({ people, open }: { people: Presence[]; open: (path: string) => void }) {
  if (!people.length) return null;
  const rows = discs(people);
  const shown = [...new Set(people.map((p) => p.actor ?? p.name))].map((name) => {
    const matches = rows.filter((r) => (r.disc.id ?? r.disc.name) === name);
    return matches.find((r) => r.disc.state === "here") ?? matches.find((r) => r.disc.state === "away") ?? matches[0];
  });
  return (
    <MenuKey
      menu="People"
      label="People"
      plain
      className="key quiet"
      align="end"
      items={rows.map(({ note, place, disc }, i) => ({
        id: String(i),
        label: disc.name,
        mark: <PersonDisc {...disc} small />,
        meta: place,
        disabled: !note,
        run: () => note && open(note),
      }))}
    >
      {shown.slice(0, 4).map(({ disc }) => (
        <PersonDisc key={disc.id ?? disc.name} {...disc} />
      ))}
      {shown.length > 4 && "+" + (shown.length - 4)}
    </MenuKey>
  );
}
