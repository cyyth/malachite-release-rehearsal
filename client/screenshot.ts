// Screenshot and annotate's Save in Malachite (the kit's): the kit hands the files (screenshots/<name>-<theme>.webp
// and <name>.scene.toml, relative to the hub); each goes up through the upload route, over the one there (it goes to
// the trash, so it can come back), so a second Save of the same name keeps the images and the scene file together
// rather than as "<name> (2)". The route keeps every write inside the hub (Hub.resolve) and caps its size.
type Upload = (path: string, body: Blob, replace?: boolean) => Promise<{ path: string }>;
export type ShotFile = { path: string; data: Blob };

export const screenshotSave =
  (upload: Upload) =>
  async (files: ShotFile[]): Promise<void> => {
    for (const f of files) await upload(f.path, f.data, true);
  };
