import { describe, it, expect } from "vitest";
import { dedupeKey, distinctRecipients, postOwner, ProfileRef } from "../../src/lib/notificationKeys";

const alice: ProfileRef = { type: "USER", id: "alice" };
const bob: ProfileRef = { type: "USER", id: "bob" };
const band: ProfileRef = { type: "BAND", id: "b1" };
const venue: ProfileRef = { type: "VENUE", id: "v1" };

describe("dedupeKey", () => {
  it("is stable for the same like", () => {
    expect(dedupeKey("POST_LIKE", alice, bob, { postId: "p1" }))
      .toBe(dedupeKey("POST_LIKE", alice, bob, { postId: "p1" }));
  });

  it("separates each comment on the same post", () => {
    expect(dedupeKey("POST_COMMENT", alice, bob, { postId: "p1", commentId: "c1" }))
      .not.toBe(dedupeKey("POST_COMMENT", alice, bob, { postId: "p1", commentId: "c2" }));
  });

  it("separates the same actor acting as a band", () => {
    expect(dedupeKey("POST_LIKE", alice, bob, { postId: "p1" }))
      .not.toBe(dedupeKey("POST_LIKE", alice, band, { postId: "p1" }));
  });

  it("separates recipients of a target-less follow", () => {
    expect(dedupeKey("FOLLOW", alice, bob, {})).not.toBe(dedupeKey("FOLLOW", band, bob, {}));
  });

  it("separates crafts", () => {
    expect(dedupeKey("CRAFT_RECOMMENDATION", alice, bob, { craft: "DJ" }))
      .not.toBe(dedupeKey("CRAFT_RECOMMENDATION", alice, bob, { craft: "BOOKER" }));
  });
});

describe("distinctRecipients", () => {
  it("drops the actor, duplicates and nulls, keeping order", () => {
    expect(distinctRecipients(band, [band, venue, null, alice, venue])).toEqual([venue, alice]);
  });

  it("only drops the actor when type and id both match", () => {
    expect(distinctRecipients({ type: "BAND", id: "alice" }, [alice])).toEqual([alice]);
  });
});

describe("postOwner", () => {
  it("returns the owner column that is set", () => {
    expect(postOwner({ ownerUserId: null, ownerBandId: "b1", ownerVenueId: null })).toEqual(band);
    expect(postOwner({ ownerUserId: "alice", ownerBandId: null, ownerVenueId: null })).toEqual(alice);
  });

  it("returns null for an ownerless post", () => {
    expect(postOwner({ ownerUserId: null, ownerBandId: null, ownerVenueId: null })).toBeNull();
  });
});
