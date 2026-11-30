import type { AdmissionFake } from './types.ts'

/** Restores an installed Account Admission test fake once. */
export class AdmissionFakeScope implements AdmissionFake {
  #restore?: () => void

  constructor(restore: () => void) {
    this.#restore = restore
  }

  restore(): void {
    const restore = this.#restore
    this.#restore = undefined
    restore?.()
  }

  [Symbol.dispose](): void {
    this.restore()
  }
}
