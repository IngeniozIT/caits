export class StrangerError extends Error {
  constructor(readonly person: string) {
    super(`${person} is a stranger`);
  }
}
