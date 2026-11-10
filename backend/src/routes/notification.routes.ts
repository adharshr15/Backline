import { RequestHandler, Router } from 'express'
import { getNotifications, getUnreadCount, markNotificationsRead } from '../controllers/notification.controller'
import { authenticate } from '../middlewares/auth.middleware'

const router = Router()

// A profile's notifications disclose who engaged with it, so every route is
// authenticated and the controller checks the caller may act as that profile.
router.use(authenticate as RequestHandler)

router.get('/', getNotifications as RequestHandler)
router.get('/unread-count', getUnreadCount as RequestHandler)
router.post('/read', markNotificationsRead as RequestHandler)

export default router
