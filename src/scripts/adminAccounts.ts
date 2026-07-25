import 'dotenv/config';
import bcrypt from 'bcrypt';
import { prisma } from '../prisma';

const command = process.argv[2];

const listAdmins = async () => {
  const admins = await prisma.user.findMany({
    where: { isAdmin: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true, email: true, createdAt: true },
  });

  if (admins.length === 0) {
    console.log('No admin users exist. Promote a user directly in the database before continuing.');
    return;
  }
  console.table(admins);
};

const resetPassword = async () => {
  const email = process.env.ADMIN_EMAIL;
  const newPassword = process.env.ADMIN_NEW_PASSWORD;

  if (!email || !newPassword) {
    throw new Error('Set ADMIN_EMAIL and ADMIN_NEW_PASSWORD for this command.');
  }
  if (newPassword.length < 12) {
    throw new Error('ADMIN_NEW_PASSWORD must be at least 12 characters.');
  }

  const admin = await prisma.user.findFirst({ where: { email, isAdmin: true } });
  if (!admin) throw new Error(`No admin user found for ${email}.`);

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await prisma.user.update({ where: { id: admin.id }, data: { passwordHash } });
  console.log(`Password reset for admin ${admin.email}.`);
};

const main = async () => {
  if (command === 'list') await listAdmins();
  else if (command === 'reset-password') await resetPassword();
  else throw new Error('Use either "list" or "reset-password".');
};

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());
