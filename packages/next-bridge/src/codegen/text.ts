export const quote = (text: string) => JSON.stringify(text);

export const propertyKey = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name));

/** By code unit, so the order does not depend on the locale. */
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
