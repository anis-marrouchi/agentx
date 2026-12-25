// What `agentx serve --stdio --cwd <dir>` runs, without loading the whole CLI.
import { startMcpServer } from "../../src/mcp"

process.chdir(process.argv[2])
void startMcpServer()
