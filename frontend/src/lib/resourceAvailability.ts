import type { Resource } from "../types/library";

export const getResourceQueueMetrics = (resource: Resource) => {
  const availableCopies = resource.availableCopies ?? 0;
  const pendingBorrowRequests = resource.pendingBorrowRequests ?? 0;
  const borrowableCopies = resource.borrowableCopies ?? Math.max(availableCopies - pendingBorrowRequests, 0);
  // Pending requests do not block new ones: a book is open while a copy is on the shelf.
  const queueFull = resource.queueFull ?? false;
  const canBorrow = resource.canBorrow ?? availableCopies > 0;

  return {
    availableCopies,
    pendingBorrowRequests,
    borrowableCopies,
    queueFull,
    canBorrow,
  };
};

// Student-facing book cards show two states only: whether a new borrow request
// is possible right now. Copy counts and pending requests stay admin-only.
export const formatResourceAvailabilityLine = (resource: Resource) =>
  getResourceQueueMetrics(resource).canBorrow ? "Available now" : "Not available right now";

export const formatResourceAvailabilityLabel = (resource: Resource) =>
  getResourceQueueMetrics(resource).canBorrow ? "Available" : "Unavailable";
