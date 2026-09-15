/** Public User response shape (design §3.3). `isAnonymous` withheld. */
export interface UserResponse {
  id: string;
  username: string;
  email: string;
  location: [number, number] | null;
  isStaff: boolean;
  isActive: boolean;
  createdAt: string;
  version: number;
}
