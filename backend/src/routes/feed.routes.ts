import { RequestHandler, Router } from 'express'
import { getHomeFeed } from '../controllers/feed.controller'
import { authenticate } from '../middlewares/auth.middleware'

const router = Router()

// Personalized and discloses the profile's follow graph, so it is authenticated
// and the controller checks the caller may act as that profile.
router.get('/', authenticate as RequestHandler, getHomeFeed as RequestHandler)

export default router
