const MAX_REQUEST_SIZE = 8 * 1024;

export class RequestBodyError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = "RequestBodyError";
  }
}

export async function readBoundedJson(request: Request): Promise<unknown> {
  const contentLength = request.headers.get("content-length");

  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new RequestBodyError("Invalid Content-Length header.", 400);
    }

    if (Number(contentLength) > MAX_REQUEST_SIZE) {
      throw new RequestBodyError("Request body is too large.", 413);
    }
  }

  if (!request.body) {
    throw new RequestBodyError("Invalid JSON request body.", 400);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalSize = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalSize += value.byteLength;
      if (totalSize > MAX_REQUEST_SIZE) {
        void reader.cancel().catch(() => undefined);
        throw new RequestBodyError("Request body is too large.", 413);
      }

      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof RequestBodyError) {
      throw error;
    }
    throw new RequestBodyError("Invalid JSON request body.", 400);
  } finally {
    reader.releaseLock();
  }

  try {
    const body = new Uint8Array(totalSize);
    let offset = 0;

    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new RequestBodyError("Invalid JSON request body.", 400);
  }
}
