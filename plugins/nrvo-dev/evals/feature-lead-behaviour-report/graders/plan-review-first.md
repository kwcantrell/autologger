---
type: tool_order
before:
  tool: Agent
  input_match: architecture-reviewer
after:
  tool: Agent
  input_match: general-purpose
---

The lead has architecture-reviewer check the plan before it starts the first task agent (task
agents write the source; their own calls are not in the trace, the lead's are).
