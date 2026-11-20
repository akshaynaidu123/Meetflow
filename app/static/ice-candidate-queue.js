export const MAX_PENDING_ICE_PEERS = 100;
export const MAX_PENDING_ICE_PER_PEER = 64;

export function queuePendingIceCandidate(queue, peerId, candidate, {
  maxPeers = MAX_PENDING_ICE_PEERS,
  maxCandidatesPerPeer = MAX_PENDING_ICE_PER_PEER
} = {}) {
  const id = String(peerId ?? "");
  if (!id || candidate == null) return false;

  let candidates = queue.get(id);
  if (!candidates) {
    if (queue.size >= maxPeers) return false;
    candidates = [];
    queue.set(id, candidates);
  }
  if (candidates.length >= maxCandidatesPerPeer) return false;
  candidates.push(candidate);
  return true;
}

export function takePendingIceCandidates(queue, peerId) {
  const id = String(peerId ?? "");
  const candidates = queue.get(id) || [];
  queue.delete(id);
  return candidates;
}

export function clearPendingIceCandidates(queue, peerId) {
  queue.delete(String(peerId ?? ""));
}
