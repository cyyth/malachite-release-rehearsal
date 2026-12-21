// Desktop presence rows feed the same people menu as the shared-hub gateway.
import { PeopleMenu } from "@paperboatlab/ui";
import type { Presence } from "../shared/types.ts";
import { peopleRows } from "./peopleRows.ts";

export function People({ people, open }: { people: Presence[]; open: (path: string) => void }) {
  return <PeopleMenu rows={peopleRows(people)} open={open} />;
}
