import { Injectable, UnauthorizedException, BadRequestException, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsEmail, IsEnum, IsOptional, IsArray, ArrayUnique, ArrayMinSize, ArrayMaxSize } from 'class-validator';
import { UserRole } from '../../common/enums';
import { assignedSiteIds } from '../../common/site-access';
import { User, UserDocument } from '../../schemas/user.schema';
import { Otp, OtpDocument } from '../../schemas/otp.schema';
import { Site, SiteDocument } from '../../schemas/site.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'crypto';
import { promisify } from 'util';

const derivePassword = promisify(scrypt);
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
async function hashQrPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = await derivePassword(password, salt, 64) as Buffer;
  return `scrypt:${salt}:${key.toString('hex')}`;
}
async function passwordMatches(stored: string, password: string) {
  if (!/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(stored)) return stored === password;
  const [, salt, hash] = stored.split(':');
  return timingSafeEqual(Buffer.from(hash, 'hex'), await derivePassword(password, salt, 64) as Buffer);
}

export class CreateRegistrationQrDto {
  @IsString() name: string;
  @IsEnum(UserRole) role: UserRole;
  @IsArray() @IsString({ each: true }) siteIds: string[];
}

export class QrTokenDto {
  @IsString() token: string;
}

export class RedeemQrDto extends QrTokenDto {
  @IsString() password: string;
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() username?: string;
}

export interface RegistrationQr {
  id: string;
  tokenHash?: string;
  name: string;
  role: UserRole;
  siteIds: string[];
  expiresAt: Date;
  createdAt: Date;
  status: 'PENDING' | 'USED' | 'REVOKED';
}

function resolveSessionSecret(): string {
  const configuredSecret = process.env.AUTH_TOKEN_SECRET || process.env.JWT_SECRET;
  if (configuredSecret) return configuredSecret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_TOKEN_SECRET must be configured in production.');
  }
  return 'booran-warranty-local-development-session-secret';
}

export class UserProfileDto {
  @ApiPropertyOptional()
  username?: string;
  @ApiProperty({ example: 'usr_admin_1' })
  id: string;

  @ApiProperty({ example: 'Marcus Vance' })
  name: string;

  @ApiProperty({ example: 'admin@booran.com.au' })
  email: string;

  @ApiProperty({ enum: UserRole, example: UserRole.ADMIN })
  role: UserRole;

  @ApiProperty({ example: 'site_cranbourne_byd' })
  defaultSiteId: string;

  @ApiProperty({ example: ['site_cranbourne_byd', 'site_dandenong_multi'] })
  authorizedSiteIds: string[];
}

export class LoginDto {
  @ApiProperty({ example: 'admin@booran.com.au', description: 'Email address or staff username' })
  @IsString()
  email: string;

  @ApiProperty({ example: 'Booran2026!' })
  @IsString()
  password: string;

  @ApiPropertyOptional({ enum: UserRole, example: UserRole.ADMIN })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;
}

export class WorkshopPinDto {
  @IsString()
  workshopPin: string;
}

export class SignupDto extends WorkshopPinDto {
  @ApiProperty({ example: 'David Miller' })
  @IsString()
  name: string;

  @ApiPropertyOptional({ example: 'david.miller@booran.com.au' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: '001234', description: 'Unique username or employee number' })
  @IsOptional()
  @IsString()
  username?: string;

  @ApiProperty({ example: 'Booran2026!' })
  @IsString()
  password: string;

  @ApiProperty({ enum: UserRole, example: UserRole.TECHNICIAN })
  @IsEnum(UserRole)
  role: UserRole;

  @ApiPropertyOptional({ example: 'site_cranbourne_byd' })
  @IsOptional()
  @IsString()
  siteId?: string;

  @ApiPropertyOptional({ example: ['site_cranbourne_byd', 'site_dandenong_multi'] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  authorizedSiteIds?: string[];
}

export class CreateUserDto {
  @ApiProperty({ example: 'Sarah Jenkins' })
  @IsString()
  name: string;

  @ApiProperty({ example: 'sarah.j@booran.com.au' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'Booran2026!' })
  @IsString()
  password: string;

  @ApiProperty({ enum: UserRole, example: UserRole.ADMIN })
  @IsEnum(UserRole)
  role: UserRole;

  @ApiPropertyOptional({ example: 'site_cranbourne_byd' })
  @IsOptional()
  @IsString()
  siteId?: string;

  @ApiPropertyOptional({ example: ['site_cranbourne_byd', 'site_dandenong_multi'] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  authorizedSiteIds?: string[];
}

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'Jake Smith' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ example: 'technician@booran.com.au' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ enum: UserRole, example: UserRole.TECHNICIAN })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({ example: 'site_cranbourne_byd' })
  @IsOptional()
  @IsString()
  siteId?: string;

  @ApiPropertyOptional({ example: ['site_cranbourne_byd', 'site_dandenong_multi'] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  authorizedSiteIds?: string[];

  @ApiPropertyOptional({ example: 'NewPass2026!' })
  @IsOptional()
  @IsString()
  password?: string;
}

export class SendRegistrationOtpDto {
  @ApiProperty({ example: 'technician@booran.com.au' })
  @IsEmail()
  email: string;

  @ApiPropertyOptional({ example: 'Jake Smith' })
  @IsOptional()
  @IsString()
  name?: string;
}

export class VerifyRegistrationOtpDto {
  @ApiProperty({ example: 'technician@booran.com.au' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  otp: string;

  @ApiProperty({ example: 'Jake Smith' })
  @IsString()
  name: string;

  @ApiProperty({ example: 'Booran2026!' })
  @IsString()
  password: string;

  @ApiPropertyOptional({ enum: UserRole, example: UserRole.TECHNICIAN })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({ example: 'site_cranbourne_byd' })
  @IsOptional()
  @IsString()
  siteId?: string;
}

export class ForgotPasswordDto {
  @ApiProperty({ example: 'technician@booran.com.au' })
  @IsEmail()
  email: string;
}

export class VerifyResetOtpDto {
  @ApiProperty({ example: 'technician@booran.com.au' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  otp: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'technician@booran.com.au' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  otp: string;

  @ApiProperty({ example: 'NewPassword2026!' })
  @IsString()
  newPassword: string;
}

export class GenericAuthResponseDto {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Verification code sent to your email' })
  message: string;

  @ApiPropertyOptional({ example: '123456' })
  devOtp?: string;
}

export class LoginResponseDto {
  @ApiProperty({ example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' })
  accessToken: string;

  @ApiProperty({ type: UserProfileDto })
  user: UserProfileDto;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly sessionSecret = resolveSessionSecret();

  constructor(
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Otp.name) private otpModel: Model<OtpDocument>,
    @InjectModel(Site.name) private siteModel: Model<SiteDocument>,
    private readonly notificationsService: NotificationsService,
  ) {}

  async onModuleInit() {
    // Enforce uniqueness before accepting registrations, including simultaneous requests.
    await this.userModel.collection.createIndex({ username: 1 }, { unique: true, sparse: true });
    try {
      const indexes = await this.userModel.collection.indexes();
      if (indexes.some((idx) => idx.name === 'supabaseUserId_1')) {
        await this.userModel.collection.dropIndex('supabaseUserId_1');
      }
    } catch (err) {
      // ignore
    }

    console.log('🔄 Synchronizing portal users in MongoDB...');
    const defaultUsers = [
      {
        id: 'usr_admin_1',
        name: 'Marcus Vance',
        email: 'admin@booran.com.au',
        passwordHash: 'Booran2026!',
        role: UserRole.ADMIN,
        defaultSiteId: 'site_cranbourne_byd',
        authorizedSiteIds: ['site_cranbourne_byd', 'site_dandenong_multi', 'site_cheltenham_mg', 'site_berwick_toyota_ford'],
        isActive: true,
      },
      {
        id: 'usr_tech_1',
        name: 'Jake Smith',
        email: 'technician@booran.com.au',
        passwordHash: 'Booran2026!',
        role: UserRole.TECHNICIAN,
        defaultSiteId: 'site_cranbourne_byd',
        authorizedSiteIds: ['site_cranbourne_byd'],
        isActive: true,
      },
    ];

    for (const user of defaultUsers) {
      await this.userModel.updateOne(
        { id: user.id },
        { $setOnInsert: user },
        { upsert: true },
      );
    }
    console.log(`✅ Successfully synchronized ${defaultUsers.length} portal users (ADMIN & TECHNICIAN) into MongoDB`);
  }

  async registrationSites() {
    return this.siteModel.find({ isActive: true }, { _id: 0, id: 1, name: 1, code: 1, isActive: 1 }).lean();
  }

  async findAllUsers(): Promise<UserProfileDto[]> {
    const users = await this.userModel.find({ isActive: true }).lean();
    return users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      username: u.username,
      role: u.role as UserRole,
      defaultSiteId: u.defaultSiteId,
      authorizedSiteIds: u.authorizedSiteIds,
    }));
  }

  async createUser(dto: CreateUserDto): Promise<UserProfileDto> {
    if (!dto.email || !dto.name || !dto.password) {
      throw new BadRequestException('Name, email, and password are required.');
    }

    const email = dto.email.toLowerCase().trim();
    const existing = await this.userModel.findOne({ email }).lean();
    if (existing) {
      throw new BadRequestException('An account with this email address already exists.');
    }

    const role = dto.role;
    const requestedSites = [...new Set((dto.authorizedSiteIds || []).filter(Boolean))];
    const siteId = dto.siteId || requestedSites[0] || 'site_cranbourne_byd';
    const authorizedSiteIds = requestedSites.length ? requestedSites : dto.siteId ? [dto.siteId] : [];

    if (role === UserRole.CLERK && authorizedSiteIds.length === 0) {
      throw new BadRequestException('A Warranty Clerk must be assigned to at least one site.');
    }
    if (role === UserRole.TECHNICIAN && authorizedSiteIds.length === 0) {
      throw new BadRequestException('A Technician must be assigned to at least one site.');
    }
    if (!authorizedSiteIds.includes(siteId)) {
      authorizedSiteIds.unshift(siteId);
    }
    if (role === UserRole.CLERK || role === UserRole.TECHNICIAN) {
      await this.assertSitesAreActive(authorizedSiteIds);
    }

    const newUser = new this.userModel({
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: dto.name.trim(),
      email,
      passwordHash: dto.password,
      role,
      defaultSiteId: siteId,
      authorizedSiteIds,
      isActive: true,
    });

    const saved = (await newUser.save()).toObject();

    return {
      id: saved.id,
      name: saved.name,
      email: saved.email,
      role: saved.role as UserRole,
      defaultSiteId: saved.defaultSiteId,
      authorizedSiteIds: saved.authorizedSiteIds,
    };
  }

  async deleteUser(id: string): Promise<{ success: boolean; message: string }> {
    if (id === 'usr_admin_1') {
      throw new BadRequestException('The primary system administrator account cannot be deleted.');
    }

    const user = await this.userModel.findOne({ id });
    if (!user) {
      throw new NotFoundException(`User with ID '${id}' not found.`);
    }
    await this.userModel.deleteOne({ id });
    return {
      success: true,
      message: `User account for '${user.name}' has been deleted successfully.`,
    };
  }

  async updateUser(id: string, dto: UpdateUserDto): Promise<UserProfileDto> {
    const user = await this.userModel.findOne({ id });
    if (!user) {
      throw new NotFoundException(`User with ID '${id}' not found.`);
    }

    const previousRole = user.role;
    if (dto.name) user.name = dto.name.trim();
    if (dto.email) user.email = dto.email.toLowerCase().trim();
    if (dto.role) user.role = dto.role;
    const nextRole = user.role as UserRole;
    const requestedSites = dto.authorizedSiteIds
      ? [...new Set(dto.authorizedSiteIds.filter(Boolean))]
      : assignedSiteIds(user);
    if (dto.authorizedSiteIds !== undefined && dto.siteId && !requestedSites.includes(dto.siteId)) {
      throw new BadRequestException('The default site must be one of the assigned sites.');
    }
    let nextDefaultSiteId = dto.siteId || user.defaultSiteId || requestedSites[0];

    if (nextRole === UserRole.ADMIN) {
      if (dto.authorizedSiteIds !== undefined || dto.siteId) {
        if (dto.siteId && !requestedSites.includes(dto.siteId)) requestedSites.unshift(dto.siteId);
        await this.assertSitesAreActive(requestedSites);
      }
      user.authorizedSiteIds = requestedSites;
    } else if (nextRole === UserRole.TECHNICIAN) {
      let technicianSites = requestedSites;
      if (dto.authorizedSiteIds === undefined &&
        dto.siteId && (previousRole !== nextRole || !requestedSites.includes(dto.siteId))) {
        technicianSites = [dto.siteId];
      }
      if (dto.siteId && !technicianSites.includes(dto.siteId)) technicianSites.unshift(dto.siteId);
      nextDefaultSiteId = technicianSites.includes(nextDefaultSiteId) ? nextDefaultSiteId : technicianSites[0];
      if (dto.authorizedSiteIds !== undefined || dto.siteId || previousRole !== nextRole) {
        await this.assertSitesAreActive(technicianSites);
      }
      user.authorizedSiteIds = technicianSites;
    } else {
      if (dto.siteId && !requestedSites.includes(dto.siteId)) {
        throw new BadRequestException('The default site must be one of the assigned sites.');
      }
      nextDefaultSiteId = requestedSites.includes(nextDefaultSiteId) ? nextDefaultSiteId : requestedSites[0];
      await this.assertSitesAreActive(requestedSites);
      user.authorizedSiteIds = requestedSites;
    }
    user.defaultSiteId = nextDefaultSiteId || user.authorizedSiteIds[0] || '';
    if (dto.password) user.passwordHash = user.username ? await hashQrPassword(dto.password) : dto.password;

    const saved = await user.save();
    return {
      id: saved.id,
      name: saved.name,
      email: saved.email,
      username: saved.username,
      role: saved.role as UserRole,
      defaultSiteId: saved.defaultSiteId,
      authorizedSiteIds: saved.authorizedSiteIds,
    };
  }

  async login(dto: LoginDto): Promise<LoginResponseDto> {
    if (!dto.email?.trim() || !dto.password || dto.password.length > 1024) {
      throw new BadRequestException('Username or email and a valid password are required.');
    }

    const identifier = dto.email.toLowerCase().trim();
    const userByEmail = await this.userModel.findOne(identifier.includes('@')
      ? { email: identifier, username: { $exists: false } }
      : { username: identifier }).lean();

    if (!userByEmail) {
      throw new UnauthorizedException('Incorrect username, email, or password.');
    }

    if (!(await passwordMatches(userByEmail.passwordHash, dto.password))) {
      throw new UnauthorizedException('Incorrect password. Please try again.');
    }

    if (dto.role && userByEmail.role !== dto.role) {
      throw new UnauthorizedException(
        `This account is registered as ${userByEmail.role}. Please select the correct role.`,
      );
    }

    if (userByEmail.isActive === false) {
      throw new UnauthorizedException('Your account has been deactivated. Please contact your administrator.');
    }

    const assigned = assignedSiteIds(userByEmail);
    const profile: UserProfileDto = {
      id: userByEmail.id,
      name: userByEmail.name,
      email: userByEmail.email,
      username: userByEmail.username,
      role: userByEmail.role as UserRole,
      defaultSiteId: assigned.includes(userByEmail.defaultSiteId) ? userByEmail.defaultSiteId : assigned[0] || '',
      authorizedSiteIds: assigned,
    };

    return {
      accessToken: this.issueAccessToken(userByEmail.id, userByEmail.sessionVersion),
      user: profile,
    };
  }

  async verifyWorkshopPin(pin: string): Promise<void> {
    const configuredHash = process.env.WORKSHOP_PIN_HASH;
    if (!configuredHash || !/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(configuredHash)) {
      throw new ServiceUnavailableException('Workshop registration is unavailable.');
    }
    if (!/^\d{4}$/.test(pin) || !(await passwordMatches(configuredHash, pin))) {
      throw new UnauthorizedException('Incorrect workshop PIN. Please try again.');
    }
  }

  async signup(dto: SignupDto): Promise<LoginResponseDto> {
    await this.verifyWorkshopPin(dto.workshopPin);
    const username = dto.username?.trim().toLowerCase();
    const suppliedEmail = dto.email?.trim().toLowerCase();
    if (!!username === !!suppliedEmail) {
      throw new BadRequestException('Enter a username or employee number, or an email address.');
    }
    if (username && !/^[a-z0-9][a-z0-9_.-]{2,39}$/.test(username)) {
      throw new BadRequestException('Username or employee number must be 3–40 letters, digits, dots, underscores, or hyphens.');
    }
    if (suppliedEmail?.endsWith('@staff.booran.invalid')) {
      throw new BadRequestException('Please use your work email address.');
    }
    if (!dto.name?.trim() || dto.name.trim().length > 150 || !dto.password || dto.password.length < 6 || dto.password.length > 1024) {
      throw new BadRequestException('Enter your full name and a password of 6–1024 characters.');
    }
    // Match the username account representation already used by staff QR registration.
    const email = suppliedEmail || `${username}@staff.booran.invalid`;
    const existing = await this.userModel.findOne(username ? { $or: [{ username }, { email }] } : { email }).lean();
    if (existing) {
      throw new BadRequestException(username ? 'This username or employee number is already in use.' : 'An account with this email address already exists.');
    }

    // Public registration is restricted to Workshop Technicians
    const role = UserRole.TECHNICIAN;
    const siteIds = dto.authorizedSiteIds ?? [dto.siteId || 'site_cranbourne_byd'];
    if (!Array.isArray(siteIds) || !siteIds.length || siteIds.length > 50 ||
        siteIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(siteIds).size !== siteIds.length) {
      throw new BadRequestException('Select between 1 and 50 distinct dealership sites.');
    }
    const siteId = dto.siteId || siteIds[0];
    if (!siteIds.includes(siteId)) {
      throw new BadRequestException('The primary dealership must be one of the selected sites.');
    }
    await this.assertSitesAreActive(siteIds);

    const newUser = new this.userModel({
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: dto.name.trim(),
      email,
      ...(username ? { username } : {}),
      passwordHash: await hashQrPassword(dto.password),
      role,
      defaultSiteId: siteId,
      authorizedSiteIds: siteIds,
      isActive: true,
    });

    let saved: User;
    try {
      saved = (await newUser.save()).toObject();
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new BadRequestException(username ? 'This username or employee number is already in use.' : 'An account with this email address already exists.');
      }
      throw error;
    }

    const profile: UserProfileDto = {
      id: saved.id,
      name: saved.name,
      email: saved.email,
      username: saved.username,
      role: saved.role as UserRole,
      defaultSiteId: saved.defaultSiteId,
      authorizedSiteIds: saved.authorizedSiteIds,
    };

    return {
      accessToken: this.issueAccessToken(saved.id),
      user: profile,
    };
  }

  async sendRegistrationOtp(dto: SendRegistrationOtpDto): Promise<GenericAuthResponseDto> {
    if (!dto.email || !dto.email.includes('@')) {
      throw new BadRequestException('A valid email address is required.');
    }

    const email = dto.email.toLowerCase().trim();
    const existing = await this.userModel.findOne({ email, isActive: true }).lean();
    if (existing) {
      throw new BadRequestException('An account with this email address already exists. Please sign in instead.');
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await this.otpModel.findOneAndUpdate(
      { email, purpose: 'REGISTRATION' },
      { otp, expiresAt, createdAt: new Date() },
      { upsert: true, returnDocument: 'after' },
    );

    console.log(`📧 [AUTH OTP] Registration verification code for ${email}: ${otp}`);

    try {
      await this.notificationsService.sendRegistrationOtpEmail(email, otp);
    } catch (err: any) {
      console.error(`⚠️ [AUTH OTP] Failed to send registration email to ${email}:`, err?.message || err);
    }

    return {
      success: true,
      message: `Verification code sent to ${email}`,
    };
  }

  async verifyRegistrationOtp(dto: VerifyRegistrationOtpDto): Promise<LoginResponseDto> {
    if (!dto.email || !dto.otp) {
      throw new BadRequestException('Email and verification code are required.');
    }

    const email = dto.email.toLowerCase().trim();
    const otpRecord = await this.otpModel.findOne({
      email,
      purpose: 'REGISTRATION',
    });

    if (!otpRecord) {
      throw new BadRequestException('No verification code found. Please request a new code.');
    }

    if (otpRecord.otp !== dto.otp.trim()) {
      throw new BadRequestException('Incorrect verification code. Please check and try again.');
    }

    if (new Date() > otpRecord.expiresAt) {
      await this.otpModel.deleteOne({ _id: otpRecord._id });
      throw new BadRequestException('Verification code has expired. Please request a new code.');
    }

    await this.otpModel.deleteOne({ _id: otpRecord._id });

    const existing = await this.userModel.findOne({ email }).lean();
    if (existing) {
      throw new BadRequestException('An account with this email address already exists.');
    }

    // Public self-registration is strictly for Technicians
    const role = UserRole.TECHNICIAN;
    const siteId = dto.siteId || 'site_cranbourne_byd';

    const newUser = new this.userModel({
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: dto.name || 'Technician',
      email,
      passwordHash: dto.password || 'Booran2026!',
      role,
      defaultSiteId: siteId,
      authorizedSiteIds: [siteId],
      isActive: true,
    });

    const saved = (await newUser.save()).toObject();

    const profile: UserProfileDto = {
      id: saved.id,
      name: saved.name,
      email: saved.email,
      role: saved.role as UserRole,
      defaultSiteId: saved.defaultSiteId,
      authorizedSiteIds: saved.authorizedSiteIds,
    };

    return {
      accessToken: this.issueAccessToken(saved.id),
      user: profile,
    };
  }

  async sendForgotPasswordOtp(dto: ForgotPasswordDto): Promise<GenericAuthResponseDto> {
    if (!dto.email) {
      throw new BadRequestException('Email is required.');
    }

    const email = dto.email.toLowerCase().trim();
    if (email.endsWith('@staff.booran.invalid')) {
      throw new BadRequestException('Ask your administrator for a password reset QR.');
    }
    const existing = await this.userModel.findOne({ email, isActive: true }).lean();
    if (!existing) {
      throw new BadRequestException('No active account found with this email address.');
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await this.otpModel.findOneAndUpdate(
      { email, purpose: 'PASSWORD_RESET' },
      { otp, expiresAt, createdAt: new Date() },
      { upsert: true, returnDocument: 'after' },
    );

    console.log(`📧 [AUTH OTP] Password reset code for ${email}: ${otp}`);

    try {
      await this.notificationsService.sendForgotPasswordOtpEmail(email, otp);
    } catch (err: any) {
      console.error(`⚠️ [AUTH OTP] Failed to send password reset email to ${email}:`, err?.message || err);
    }

    return {
      success: true,
      message: `Password reset code sent to ${email}`,
    };
  }

  async verifyResetOtp(dto: VerifyResetOtpDto): Promise<GenericAuthResponseDto> {
    if (!dto.email || !dto.otp) {
      throw new BadRequestException('Email and verification code are required.');
    }

    const email = dto.email.toLowerCase().trim();
    const otpRecord = await this.otpModel.findOne({
      email,
      purpose: 'PASSWORD_RESET',
    });

    if (!otpRecord || otpRecord.otp !== dto.otp.trim()) {
      throw new BadRequestException('Incorrect verification code. Please check and try again.');
    }

    if (new Date() > otpRecord.expiresAt) {
      await this.otpModel.deleteOne({ _id: otpRecord._id });
      throw new BadRequestException('Verification code has expired. Please request a new code.');
    }

    return {
      success: true,
      message: 'Verification code confirmed. You can now set your new password.',
    };
  }

  async resetPassword(dto: ResetPasswordDto): Promise<GenericAuthResponseDto> {
    if (!dto.email || !dto.otp || !dto.newPassword) {
      throw new BadRequestException('Email, verification code, and new password are required.');
    }

    const email = dto.email.toLowerCase().trim();
    if (email.endsWith('@staff.booran.invalid')) {
      throw new BadRequestException('Ask your administrator for a password reset QR.');
    }
    const otpRecord = await this.otpModel.findOne({
      email,
      purpose: 'PASSWORD_RESET',
    });

    if (!otpRecord || otpRecord.otp !== dto.otp.trim()) {
      throw new BadRequestException('Invalid or expired password reset code.');
    }

    if (new Date() > otpRecord.expiresAt) {
      await this.otpModel.deleteOne({ _id: otpRecord._id });
      throw new BadRequestException('Password reset code has expired.');
    }

    await this.userModel.updateOne(
      { email },
      { $set: { passwordHash: dto.newPassword } },
    );

    await this.otpModel.deleteOne({ _id: otpRecord._id });

    return {
      success: true,
      message: 'Password updated successfully. You can now sign in with your new password.',
    };
  }

  async getMe(userId: string, sessionVersion?: number): Promise<UserProfileDto> {
    const user = await this.userModel.findOne({ id: userId, isActive: true }).lean();
    if (!user) {
      throw new UnauthorizedException('User session not found');
    }
    if (sessionVersion !== undefined && sessionVersion !== (user.sessionVersion ?? 0)) {
      throw new UnauthorizedException('Your password has changed. Please sign in again.');
    }
    const assigned = assignedSiteIds(user);
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      username: user.username,
      role: user.role as UserRole,
      defaultSiteId: assigned.includes(user.defaultSiteId) ? user.defaultSiteId : assigned[0] || '',
      authorizedSiteIds: assigned,
    };
  }

  private get registrationQrs() {
    return this.userModel.db.collection<RegistrationQr>('staff_registration_qrs');
  }

  async listRegistrationQrs() {
    return this.registrationQrs.find({}, { projection: { _id: 0, tokenHash: 0 } })
      .sort({ createdAt: -1 }).limit(500).toArray();
  }

  async createRegistrationQr(dto: CreateRegistrationQrDto) {
    const name = dto.name.trim();
    const siteIds = [...new Set(dto.siteIds.map(id => id.trim()))];
    if (!name || name.length > 150 || !siteIds.length || siteIds.length > 50 ||
        ![UserRole.TECHNICIAN, UserRole.CLERK].includes(dto.role)) {
      throw new BadRequestException('Enter a staff name, a technician or clerk role, and at least one dealership.');
    }
    await this.assertSitesAreActive(siteIds);
    const id = randomUUID();
    const token = `${id}.${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await this.registrationQrs.insertOne({
      id, tokenHash: hashToken(token), name, role: dto.role, siteIds,
      expiresAt, createdAt: new Date(), status: 'PENDING',
    });
    return { id, token, expiresAt };
  }

  async revokeRegistrationQr(id: string) {
    const result = await this.registrationQrs.updateOne({ id, status: 'PENDING' }, {
      $set: { status: 'REVOKED' }, $unset: { tokenHash: '' },
    });
    if (!result.matchedCount) throw new BadRequestException('This invitation is no longer pending.');
    return { success: true };
  }

  async replaceRegistrationQr(id: string) {
    const token = `${id}.${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const result = await this.registrationQrs.updateOne({ id, status: 'PENDING' }, {
      $set: { tokenHash: hashToken(token), expiresAt },
    });
    if (!result.matchedCount) throw new BadRequestException('This invitation is no longer pending.');
    return { id, token, expiresAt };
  }

  private pendingRegistration(token: string) {
    return { id: token.split('.')[0], tokenHash: hashToken(token), status: 'PENDING' as const, expiresAt: { $gt: new Date() } };
  }

  async inspectRegistrationQr(token: string) {
    const invite = await this.registrationQrs.findOne(this.pendingRegistration(token));
    if (!invite) throw new BadRequestException('This registration link is invalid, expired, or already used.');
    const sites = await this.siteModel.find({ id: { $in: invite.siteIds } }).lean();
    return { name: invite.name, role: invite.role, sites: sites.map(site => site.name), expiresAt: invite.expiresAt };
  }

  async redeemRegistrationQr(dto: RedeemQrDto) {
    const name = dto.name?.trim();
    const username = dto.username?.trim().toLowerCase();
    if (!name || name.length > 150 || !username || !/^[a-z0-9][a-z0-9_.-]{2,39}$/.test(username)) {
      throw new BadRequestException('Enter a name and a username of 3–40 letters, digits, dots, underscores, or hyphens.');
    }
    const invite = await this.registrationQrs.findOne(this.pendingRegistration(dto.token));
    if (!invite) throw new BadRequestException('This registration link is invalid, expired, or already used.');
    await this.assertSitesAreActive(invite.siteIds);
    const passwordHash = await this.prepareQrPassword(dto.password);
    try {
      await this.userModel.db.transaction(async session => {
        const consumed = await this.registrationQrs.updateOne(this.pendingRegistration(dto.token), {
          $set: { status: 'USED' }, $unset: { tokenHash: '' },
        }, { session });
        if (!consumed.matchedCount) throw new BadRequestException('This registration link is invalid, expired, or already used.');
        await this.userModel.create([{
          id: `usr_${randomUUID()}`, name, username,
          email: `${username}@staff.booran.invalid`, passwordHash, role: invite.role,
          defaultSiteId: invite.siteIds[0], authorizedSiteIds: invite.siteIds, isActive: true,
        }], { session });
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new BadRequestException('That username is already taken.');
      }
      throw error;
    }
    return { success: true };
  }

  async createPasswordResetQr(id: string) {
    const token = `${id}.${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const result = await this.userModel.updateOne({
      id, isActive: true, role: { $in: [UserRole.TECHNICIAN, UserRole.CLERK] },
    }, { $set: { resetQrHash: hashToken(token), resetQrExpiresAt: expiresAt } });
    if (!result.matchedCount) throw new NotFoundException('Active technician or clerk account not found.');
    return { token, expiresAt };
  }

  async redeemPasswordResetQr(dto: RedeemQrDto) {
    const filter = {
      id: dto.token.split('.')[0], isActive: true, resetQrHash: hashToken(dto.token),
      role: { $in: [UserRole.TECHNICIAN, UserRole.CLERK] },
    };
    const unavailable = () => new BadRequestException('This reset link is invalid, expired, or already used.');
    if (!await this.userModel.exists({ ...filter, resetQrExpiresAt: { $gt: new Date() } })) throw unavailable();
    const passwordHash = await this.prepareQrPassword(dto.password);
    const result = await this.userModel.updateOne({ ...filter, resetQrExpiresAt: { $gt: new Date() } }, {
      $set: { passwordHash }, $inc: { sessionVersion: 1 }, $unset: { resetQrHash: '', resetQrExpiresAt: '' },
    });
    if (!result.matchedCount) throw unavailable();
    return { success: true };
  }

  private prepareQrPassword(password: string) {
    if (password.length < 10 || password.length > 128) {
      throw new BadRequestException('Password must be 10–128 characters.');
    }
    return hashQrPassword(password);
  }

  async resolveUserFromAuthorization(
    authorization?: string,
    _fallbackUserId?: string,
  ): Promise<UserProfileDto> {
    const token = authorization?.replace(/^Bearer\s+/i, '');
    if (!token) {
      throw new UnauthorizedException('A valid user session is required.');
    }
    const claims = this.verifyAccessToken(token);
    return this.getMe(claims.sub, claims.sessionVersion ?? 0);
  }

  private issueAccessToken(userId: string, sessionVersion = 0): string {
    const payload = Buffer.from(JSON.stringify({
      sub: userId,
      sessionVersion,
      exp: Date.now() + 8 * 60 * 60 * 1000,
    })).toString('base64url');
    const signature = createHmac('sha256', this.sessionSecret).update(payload).digest('base64url');
    return `session_v1.${payload}.${signature}`;
  }

  private verifyAccessToken(token: string): { sub: string; sessionVersion?: number } {
    const [version, payload, providedSignature] = token.split('.');
    if (version !== 'session_v1' || !payload || !providedSignature) {
      throw new UnauthorizedException('Your session is invalid. Please sign in again.');
    }

    const expectedSignature = createHmac('sha256', this.sessionSecret).update(payload).digest('base64url');
    const expected = Buffer.from(expectedSignature);
    const provided = Buffer.from(providedSignature);
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      throw new UnauthorizedException('Your session is invalid. Please sign in again.');
    }

    try {
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        sub?: string;
        exp?: number;
        sessionVersion?: number;
      };
      if (!claims.sub || !claims.exp || claims.exp <= Date.now()) {
        throw new Error('expired');
      }
      return { sub: claims.sub, sessionVersion: claims.sessionVersion };
    } catch {
      throw new UnauthorizedException('Your session has expired. Please sign in again.');
    }
  }

  private async assertSitesAreActive(siteIds: string[]): Promise<void> {
    const activeSiteCount = await this.siteModel.countDocuments({
      id: { $in: siteIds },
      isActive: true,
    });
    if (activeSiteCount !== siteIds.length) {
      throw new BadRequestException('Every assigned dealership site must exist and be active.');
    }
  }

  async assertAdmin(authorization?: string, fallbackUserId?: string): Promise<UserProfileDto> {
    const user = await this.resolveUserFromAuthorization(authorization, fallbackUserId);
    if (user.role !== UserRole.ADMIN) {
      throw new UnauthorizedException('Administrator access is required.');
    }
    return user;
  }
}
