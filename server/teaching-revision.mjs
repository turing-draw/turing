import { createHash } from 'node:crypto';
import { validateLesson } from '../src/lib/lesson.mjs';

// Read-only content identity. Disk edits may preserve updatedAt; layouts and snapshots
// are derived artifacts, not part of the course version a teaching action refers to.
export function teachingCourseRevision(lesson) {
  return createHash('sha256').update(JSON.stringify(validateLesson(lesson))).digest('hex');
}
