import { teachingCourseRevision } from '../../server/teaching-revision.mjs';

export const streamId = 'cache-reading';
export const scope = { ownerId: 'one', streamId };

export function snapshot(title) {
  const lesson = { title, nodes: [{ id: title, label: title }], edges: [],
    steps: [{ id: 1, title: title + ' 讲解', narration: title + ' 正文', focus: [title] }] };
  return { session: { sessionId: 'course', lesson }, courseRevision: teachingCourseRevision(lesson) };
}

export function teaching(data, seq) {
  return { kind: 'action', courseRevision: data.courseRevision, expiresAt: Date.now() + 25000,
    action: { schemaVersion: 1, eventId: 'event-' + seq, sessionId: data.session.sessionId,
      courseRevision: data.courseRevision, diagramId: 'main',
      frames: [{ id: 'show', title: '现场讲解', text: '只在网络首绘后接收', focus: [data.session.lesson.nodes[0].id], demo: [] }] } };
}
