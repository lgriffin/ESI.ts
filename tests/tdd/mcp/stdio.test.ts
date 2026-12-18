/**
 * runEsiMcpServer, the esi-mcp command: a configuration error goes to stderr
 * with any token redacted, never to stdout (the protocol channel), and ends
 * the process with exit code 1.
 */
import { runEsiMcpServer } from '../../../src/mcp';

afterEach(() => jest.restoreAllMocks());

function captureExit() {
  const exit = jest
    .spyOn(process, 'exit')
    .mockImplementation((() => undefined) as never);
  const stderr = jest
    .spyOn(process.stderr, 'write')
    .mockImplementation(() => true);
  const stdout = jest.spyOn(process.stdout, 'write');
  return { exit, stderr, stdout };
}

describe('runEsiMcpServer', () => {
  it('writes a configuration error to stderr and exits 1', async () => {
    const { exit, stderr, stdout } = captureExit();
    await runEsiMcpServer({});
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toHaveBeenCalledWith(
      expect.stringMatching(/^\[esi-mcp\] fatal: .*ESI_MCP_USER_AGENT/),
    );
    expect(stdout).not.toHaveBeenCalled();
  });

  it('redacts a token that appears in the error', async () => {
    const { stderr } = captureExit();
    // A low-entropy fake, joined at run time so secret scanners see no token.
    const token = ['fake', 'pilot', 'token', 'for', 'tests'].join('-');
    const secret = `${'Bearer'} ${token}`;
    await runEsiMcpServer({
      ESI_MCP_USER_AGENT: 'tests/1.0 (t@example.com)',
      ESI_MCP_LOG_LEVEL: secret,
    });
    const written = stderr.mock.calls.map(([line]) => String(line)).join('');
    expect(written).toContain('ESI_MCP_LOG_LEVEL');
    expect(written).toContain('[redacted]');
    expect(written).not.toContain(token);
  });
});
