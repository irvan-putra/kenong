// The queue lives in one JSON file, written whole and atomically. It holds the
// exact image bytes' identity (a content hash plus the file in data/blobs), the
// caption, the account, the slot and every state change.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { NotFoundError } from './errors.js';

export const STATE_FILE_VERSION = 1;
const MAX_EVENTS = 10000;

function emptyState() {
  return { version: STATE_FILE_VERSION, posts: {}, approvals: {}, reminders: {}, events: [] };
}

function checkState(state, path) {
  const ok = state && typeof state === 'object' && typeof state.posts === 'object' && typeof state.approvals === 'object' && typeof state.reminders === 'object' && Array.isArray(state.events);
  if (!ok) {
    throw new Error(`${path} is not a Kenong queue file`);
  }
  return state;
}

export class Store {
  constructor(file, data) {
    this.file = file;
    this.data = data;
    this.chain = Promise.resolve();
  }

  static async open(file) {
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        return new Store(file, emptyState());
      }
      throw new Error(`cannot read the queue file ${file}: ${error.message}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`the queue file ${file} is not valid JSON: ${error.message}`);
    }
    return new Store(file, checkState(parsed, file));
  }

  posts() {
    return Object.values(this.data.posts);
  }

  getPost(id) {
    const post = this.data.posts[id];
    if (!post) {
      throw new NotFoundError(`no post with id ${id}`);
    }
    return post;
  }

  putPost(post) {
    this.data.posts[post.id] = post;
  }

  approvals() {
    return Object.values(this.data.approvals);
  }

  getApproval(id) {
    const approval = this.data.approvals[id];
    if (!approval) {
      throw new NotFoundError(`no approval with id ${id}`);
    }
    return approval;
  }

  putApproval(approval) {
    this.data.approvals[approval.id] = approval;
  }

  approvalForPost(postId) {
    return this.approvals().find((approval) => approval.post_id === postId && approval.state === 'pending') ?? null;
  }

  reminders() {
    return Object.values(this.data.reminders);
  }

  putReminder(reminder) {
    this.data.reminders[reminder.id] = reminder;
  }

  reminderForPost(postId) {
    return this.reminders().find((reminder) => reminder.post_id === postId) ?? null;
  }

  record(event) {
    this.data.events.push(event);
    if (this.data.events.length > MAX_EVENTS) {
      this.data.events.splice(0, this.data.events.length - MAX_EVENTS);
    }
  }

  eventsFor(postId) {
    return this.data.events.filter((event) => event.post_id === postId);
  }

  async save() {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    await rename(temporary, this.file);
  }

  // Every change goes through here, one at a time, and is on disk before the
  // caller gets its answer back.
  mutate(fn) {
    const run = this.chain.then(async () => {
      const result = await fn(this.data);
      await this.save();
      return result;
    });
    this.chain = run.catch(() => {});
    return run;
  }
}
