import { configured, type IndexEnv } from "./env";
import { indexDocuments } from "./index-docs";

const worker = {
  async scheduled(_event: ScheduledController, env: IndexEnv): Promise<void> {
    if (!configured(env.TURBOPUFFER_API_KEY)) {
      console.error(JSON.stringify({ message: "index skipped", reason: "missing api key" }));
      return;
    }
    const result = await indexDocuments(env);
    console.log(JSON.stringify({ message: "indexed", ...result }));
  },
};

export default worker;
