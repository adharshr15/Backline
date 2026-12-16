import { prisma } from "./prisma";

/** Which post ids the given viewer profile has liked, from a candidate set. */
export async function likedPostIds(
  postIds: string[],
  viewerType?: string,
  viewerId?: string,
): Promise<Set<string>> {
  if (!viewerType || !viewerId || postIds.length === 0) return new Set();
  const likes = await prisma.postLike.findMany({
    where: { postId: { in: postIds }, likerType: viewerType, likerId: viewerId },
    select: { postId: true },
  });
  return new Set(likes.map(l => l.postId));
}
