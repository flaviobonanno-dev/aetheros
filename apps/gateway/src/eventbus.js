// Event bus in-process + outbox persistita. In produzione lo stesso contratto
// emit(topic, payload) viene pubblicato su NATS/Kafka/Redis Streams dal relay outbox.
import { randomUUID } from "node:crypto";
export class EventBus {
  constructor(store) { this.store = store; this.subscribers = new Map(); }
  on(topic, fn) { (this.subscribers.get(topic) || this.subscribers.set(topic, []).get(topic)).push(fn); }
  emit(topic, payload) {
    const event = { event_id: randomUUID(), topic, payload, at: new Date().toISOString(), published: false };
    this.store.data.outbox.push(event);
    this.store.save();
    for (const fn of this.subscribers.get(topic) || []) fn(event);
    event.published = true; // relay locale: in produzione lo marca il publisher esterno
    this.store.save();
    return event;
  }
}
