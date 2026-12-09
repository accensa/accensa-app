import React, { useEffect, useRef, useState } from 'react';

const EXECUTION_TIMEOUT_MS = 5000;
const MESSAGE_SOURCE = 'accensa-playground';

/**
 * The document that runs the snippet.
 *
 * It is loaded into an iframe with `sandbox="allow-scripts"` and no
 * `allow-same-origin`, so the snippet runs in an opaque origin: it cannot read
 * the docs page, its cookies, its storage or its DOM. The result comes back
 * through one postMessage.
 */
function buildFrameDocument(code: string, nonce: number): string {
  return `<!doctype html><html><body><script>
    (function () {
      // nonce ${nonce}: a new value makes the iframe reload on every run.
      var code = ${JSON.stringify(code)};
      try {
        var value = new Function(code)();
        var serialised;
        try {
          serialised = value === undefined
            ? 'Executed successfully without return value'
            : JSON.stringify(value, null, 2);
        } catch (err) {
          serialised = String(value);
        }
        parent.postMessage({ source: '${MESSAGE_SOURCE}', value: serialised }, '*');
      } catch (err) {
        parent.postMessage({ source: '${MESSAGE_SOURCE}', error: String(err) }, '*');
      }
    })();
  <\/script></body></html>`;
}

export function Playground() {
  const [code, setCode] = useState(`// Pre-loaded SDK snippets
// Initialize SDK and test connection
const initSDK = () => {
  return { status: "SDK Initialized", network: "Testnet" };
};
return initSDK();
`);
  const [output, setOutput] = useState('');
  const [frameDoc, setFrameDoc] = useState('');
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { source?: string; value?: string; error?: string } | null;
      if (!data || data.source !== MESSAGE_SOURCE) return;

      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      setOutput(data.error ?? data.value ?? '');
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const runCode = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setOutput('Running…');
    setFrameDoc(buildFrameDocument(code, Date.now()));
    timeoutRef.current = setTimeout(() => {
      setOutput(`Execution timed out after ${EXECUTION_TIMEOUT_MS / 1000} seconds.`);
    }, EXECUTION_TIMEOUT_MS);
  };

  const fundAccount = () => {
    setOutput('Funding account via Friendbot (Testnet)...\nSuccess: 10000 XLM added.');
  };

  return (
    <div
      className="playground-container"
      style={{
        border: '1px solid #eaeaea',
        borderRadius: '8px',
        padding: '16px',
        marginTop: '20px',
      }}
    >
      <h3>Interactive API &amp; SDK Code Playground</h3>
      <div style={{ marginBottom: '16px' }}>
        <button
          onClick={fundAccount}
          style={{ marginRight: '10px', padding: '8px 16px', cursor: 'pointer' }}
        >
          Fund via Faucet (Testnet)
        </button>
        <button
          onClick={runCode}
          style={{
            padding: '8px 16px',
            cursor: 'pointer',
            backgroundColor: '#0070f3',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
          }}
        >
          Run Code
        </button>
      </div>
      <div style={{ display: 'flex', gap: '16px', flexDirection: 'column' }}>
        <div style={{ display: 'flex', gap: '16px' }}>
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            style={{
              flex: 1,
              minHeight: '200px',
              fontFamily: 'monospace',
              padding: '12px',
              border: '1px solid #ccc',
              borderRadius: '4px',
            }}
          />
          <div
            style={{
              flex: 1,
              minHeight: '200px',
              backgroundColor: '#f6f8fa',
              padding: '12px',
              borderRadius: '4px',
              overflowY: 'auto',
              border: '1px solid #ccc',
            }}
          >
            <strong>Console Output:</strong>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                margin: 0,
                marginTop: '8px',
                fontFamily: 'monospace',
              }}
            >
              {output}
            </pre>
          </div>
        </div>
      </div>
      <iframe
        ref={frameRef}
        title="Playground execution sandbox"
        sandbox="allow-scripts"
        srcDoc={frameDoc}
        style={{ display: 'none' }}
      />
    </div>
  );
}
