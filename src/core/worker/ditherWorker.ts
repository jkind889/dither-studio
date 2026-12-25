import {
  executeWorkerRequest,
  responseTransferables,
  type WorkerRequest,
  type WorkerResponse,
} from './protocol';

/** The project compiles against the DOM lib, where `self` would be a window. */
declare const self: {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(response: WorkerResponse, transfer: Transferable[]): void;
};

self.onmessage = (event) => {
  const response = executeWorkerRequest(event.data);
  self.postMessage(response, responseTransferables(response));
};
