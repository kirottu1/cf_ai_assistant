import { Agent } from "agents";

type State = {
  messages: Array<{ role: "user" | "assistant"; content: string }>;
};

export default class PersonalAssistant extends Agent<Env, State> {
  initialState: State = { messages: [] };

  async onStart() {

  }


  async onRequest(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response("Only POST", { status: 405 });
    const { message = "", sessionId = "default" } = await request.json<any>();

 
    const history = this.state.messages.slice(-10);
    history.push({ role: "user", content: String(message) });

    const aiResp = await this.env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
      messages: [
        { role: "system", content: "You are Personal Assistant. You manage user calendars, notes, and RAG search. Confirm before destructive actions. Prefer minimal, correct actions." },
        ...history
      ],
      max_tokens: 600
    });

    const text = aiResp?.response ?? "No response";
    history.push({ role: "assistant", content: text });

    this.setState({ messages: history }); 
    return Response.json({ text, tools: [] });
  }
}
