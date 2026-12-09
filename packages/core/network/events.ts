/**
 * Simple event bus for MessagingLayer events.
 */
type Handler<T> = (payload: T) => void;

export class EventBus<T> {
  private handlers: Handler<T>[] = [];
  on(handler: Handler<T>) {
    const listener = (payload: T) => handler(payload);
    this.handlers.push(listener);
    return () => {
      this.handlers = this.handlers.filter(
        (candidate) => candidate !== listener
      );
    };
  }
  emit(payload: T) {
    for (const h of this.handlers) h(payload);
  }
}
