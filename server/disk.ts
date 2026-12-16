/** Whether a failure is for want of room: the system's own code, or Git's words for it. What Malachite keeps beside
 *  the hubs (your settings folder) may be on a disk of its own, and a full one must not stop a hub from opening
 *  (malachite#535). */
export const diskFull = (e: unknown): boolean => {
  const { code, stderr } = e as { code?: unknown; stderr?: unknown };
  return (
    code === "ENOSPC" ||
    code === "EDQUOT" ||
    /no space left|quota exceeded|out of diskspace/i.test(String(stderr ?? ""))
  );
};
