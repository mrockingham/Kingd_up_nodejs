import { Router } from 'express';
import { listSets } from '../controllers/set.controller';

const router = Router();

router.get('/', listSets);

export default router;
