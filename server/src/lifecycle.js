export function closeServersGracefully({ httpServer, webSocketServer, disconnect, timeoutMs = 10_000 }) {
  let forceTimer;
  const timedOut = new Promise(resolve => {
    forceTimer = setTimeout(() => resolve(true), timeoutMs);
    forceTimer.unref?.();
  });

  const httpClosed = new Promise((resolve, reject) => {
    try {
      httpServer.close(error => error ? reject(error) : resolve());
    } catch (error) {
      reject(error);
    }
  });
  const webSocketsClosed = new Promise((resolve, reject) => {
    try {
      webSocketServer.close(error => error ? reject(error) : resolve());
    } catch (error) {
      reject(error);
    }
  });

  for (const client of webSocketServer.clients) {
    try {
      client.close(1001, "Server shutting down.");
    } catch {
      client.terminate();
    }
  }

  const normalShutdown = Promise.all([httpClosed, webSocketsClosed]).then(() => false);
  return Promise.race([normalShutdown, timedOut]).then(async forced => {
    clearTimeout(forceTimer);
    if (forced) {
      for (const client of webSocketServer.clients) client.terminate();
      httpServer.closeAllConnections?.();
    }
    await disconnect();
    return { forced };
  }, async error => {
    clearTimeout(forceTimer);
    throw error;
  });
}
