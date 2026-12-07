import { handleTaskExecutionRequest } from "./task-runtime.js";

export default {
  async fetch(request, env) {
    return handleTaskExecutionRequest(request, env);
  },
};
