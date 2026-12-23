import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Request, Response } from 'express';
import User from '../models/User';
import { logFailure } from '../middleware/requestTrace';


function validCredentials(email: unknown, password: unknown): boolean {
    return typeof email === 'string' && email.trim().length > 0 &&
        typeof password === 'string' && password.length > 0;
}

export const Register=async (req: Request, res: Response): Promise<void> => {
    try {

        const { username, email, password } = req.body ?? {};

        if (typeof username !== 'string' || !username.trim() || !validCredentials(email, password)) {
            res.status(400).json({ error: "please fill all the fields" });
            return;
        }

        const normalizedUsername = username.trim();
        const normalizedEmail = email.trim().toLowerCase();

        const userExists = await User.findOne({
            $or: [{ email: normalizedEmail }, { username: normalizedUsername }]
        });

        if (userExists) {
            res.status(409).json({
                error: userExists.email === normalizedEmail
                    ? "Email is already registered."
                    : "Username is already taken."
            });
            return;
        }


        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const newUser = await User.create({
            username: normalizedUsername,
            email: normalizedEmail,
            password: hashedPassword
        });

        if(newUser){
            const token= jwt.sign(
                {id: newUser._id},
                process.env.JWT_SECRET as string,
                {expiresIn: '30d'}
            );
            res.status(201).json({
                _id: newUser._id,
                username: newUser.username,
                email: newUser.email,
                token:token
            });

        }else{
            res.status(400).json({ error: "Invalid user data" });
        }



    } catch (error: any) {
        if (error?.code === 11000) {
            const keyPattern = error.keyPattern ?? {};
            const keyValue = error.keyValue ?? {};
            const duplicateEmail = 'email' in keyPattern || 'email' in keyValue;
            const duplicateUsername = 'username' in keyPattern || 'username' in keyValue;
            const message = duplicateEmail && !duplicateUsername
                ? 'Email is already registered.'
                : duplicateUsername && !duplicateEmail
                    ? 'Username is already taken.'
                    : 'User already exists.';
            res.status(409).json({ error: message });
            return;
        }
        logFailure('registration_failed');
        res.status(500).json({ error: "Server Error" });
    }

};

export const Login=async(req: Request, res: Response):Promise<void>=>{
    try{
        const {email, password}=req.body ?? {};

        if (!validCredentials(email, password)) {
            res.status(400).json({ error: "Invalid credentials" });
            return;
        }

        const user= await User.findOne({email: email.trim().toLowerCase()});

        if(user && (await bcrypt.compare(password, user.password))){
            const token= jwt.sign(
                {id: user._id},
                process.env.JWT_SECRET as string,
                {expiresIn: '7d'}
            );

            res.json({
                _id: user._id,
                username: user.username,
                email: user.email,
                token: token
            });
        }else{
            res.status(400).json({ error: "Invalid credentials" });
        }
    }catch (error) {
        logFailure('login_failed');
        res.status(500).json({ error: "Server Error" });
    }
};

