import { base44 } from './base44Client';

// Pages written before the SDK offered base44.entities import their entities from here.
export const Bike = base44.entities.Bike;
export const Location = base44.entities.Location;
export const Customer = base44.entities.Customer;
export const Rental = base44.entities.Rental;
export const Review = base44.entities.Review;
export const MaintenanceLog = base44.entities.MaintenanceLog;
export const Coupon = base44.entities.Coupon;
export const AppSetting = base44.entities.AppSetting;

// The signed-in user.
export const User = base44.auth;
