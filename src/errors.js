// Error types Kenong raises on purpose, so callers can tell a bad request from a bug.
export class KenongError extends Error {
  constructor(message) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends KenongError {}
export class ConfigError extends KenongError {}
export class NotFoundError extends KenongError {}
export class StateError extends KenongError {}
