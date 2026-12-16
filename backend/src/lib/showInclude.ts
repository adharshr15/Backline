/**
 * The show shape the list and detail endpoints return.
 *
 * Reposts are stored as timestamped ShowRepost rows; withRepostLists() folds
 * them back into the repostedByUsers/Bands/Venues id lists every client
 * already reads, so moving off the implicit joins changed no response.
 */
export const showInclude = {
  venue: true,
  tour: true,
  bands: { include: { band: true } },
  reposts: { select: { reposterType: true, reposterId: true } },
  rsvpBands: { select: { id: true } },
  rsvpUsers: { select: { id: true } },
  rsvpVenues: { select: { id: true } },
} as const;

type RepostRef = { reposterType: string; reposterId: string };

export const withRepostLists = <T extends { reposts: RepostRef[] }>({ reposts, ...show }: T) => {
  const ids = (type: string) =>
    reposts.filter(r => r.reposterType === type).map(r => ({ id: r.reposterId }));

  return {
    ...show,
    repostedByUsers: ids("USER"),
    repostedByBands: ids("BAND"),
    repostedByVenues: ids("VENUE"),
  };
};
