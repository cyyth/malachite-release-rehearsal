// What the page and the server must read alike in a file's text.

/** Without a byte order mark: a text read as /api/raw gives it has none, the file may (malachite#523: a save names
 *  the hash of the text it was made on). */
export const withoutBom = (text: string) => text.replace(/^﻿/, "");
