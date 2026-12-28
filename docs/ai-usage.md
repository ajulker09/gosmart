# How I used AI to build GoSmart

I designed GoSmart and made the engineering decisions. I used OpenAI Codex to help me write code, implement my designs, debug problems, automate tests and document the project.

## My design decisions

I designed the database tables and relationships. I chose to keep each conversation’s messages and current trip draft in PostgreSQL, separate from saved trips. I also decided how to divide responsibilities across the frontend, backend and AI layer.

I designed the shift from asking the model for a complete plan upfront to letting it choose the next tool after seeing each result. I defined what context to keep, when to ask a question and how to continue from the answer without repeating a search.

I set the boundary between model decisions and backend calculations. The model interprets the request and chooses actions. The backend checks the inputs, calculates arrival times and detours, and evaluates constraints. I defined how to explain conflicts and offer alternatives while keeping the user’s requirements intact.

## My testing and review

I tested the app manually and found problems such as businesses suggested thousands of kilometres away, repeated questions after a clear answer and routes that stopped at a text reply. I directed the fixes, reviewed implementation decisions and recorded the final product demonstration.

I used Codex to trace tool calls, implement the changes and add regression tests. It also helped me check browser behaviour with simulated GPS and prepare the submission documents. [Development log](archive/ai-usage.md)
