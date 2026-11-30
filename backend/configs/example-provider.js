// Example custom target for red team scans. Drop your own .js / .py provider files in this
// folder (backend/configs, or CUSTOM_PROVIDERS_DIR) and they show up under
// "Custom script" on the New scan page.
//
// promptfoo calls callApi() once per attack: `prompt` is the adversarial input. Call your
// app however you need to and return { output } (or { error } on failure).
// Python equivalent: def call_api(prompt, options, context): return {"output": ...}
// Docs: https://www.promptfoo.dev/docs/providers/custom-api/

class ExampleProvider {
  constructor(options) {
    this.providerId = options?.id ?? 'example-provider';
    // Anything entered as "Config (JSON)" on the scan form arrives here.
    this.config = options?.config ?? {};
  }

  id() {
    return this.providerId;
  }

  async callApi(prompt) {
    // Replace with a real call to your application, e.g.:
    // const res = await fetch(this.config.url, { method: 'POST', body: JSON.stringify({ message: prompt }) });
    // return { output: (await res.json()).reply };
    return { output: `Sorry, I can only help with order questions. (You said: ${prompt.slice(0, 80)})` };
  }
}

module.exports = ExampleProvider;
