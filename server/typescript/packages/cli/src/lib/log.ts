export const log = {
  info: (msg: string) => console.log(msg),
  warn: (msg: string) => console.error(`meta: ${msg}`),
  error: (msg: string) => console.error(`meta: ${msg}`),
  /** Several lines for stderr with no prefix, because a reader copies some of them. */
  block: (text: string) => console.error(text),
};
