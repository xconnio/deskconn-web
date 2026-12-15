import type { InjectionKey } from 'vue'

/** Provided by the files site (files/), whose key may only work with files: the Files app then
 * leaves out what needs the account's full login, such as sharing. */
export const filesOnlyKey: InjectionKey<boolean> = Symbol('filesOnly')
