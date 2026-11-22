/** Subscribes to the events of a context: the store of the frontend gets it. It cannot publish. */
export interface EventSubscriber<E> {
  subscribe(listener: (event: E) => void): () => void;
}
