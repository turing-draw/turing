// Opt-in isolated preview entrypoint. Never import the production Worker or course KV handlers here.
export { CourseStreamRelay } from './stream-durable-object.mjs';
import { createStreamPreviewHandler } from './stream-preview-handler.mjs';

export default { fetch: createStreamPreviewHandler() };
