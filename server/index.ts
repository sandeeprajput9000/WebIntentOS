import 'dotenv/config';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { connectDatabase } from './db.js';
import { attachSocket, createApp } from './app.js';

const port=Number(process.env.PORT??4000);
if(process.env.NODE_ENV==='production'&&!process.env.JWT_SECRET)throw new Error('JWT_SECRET must be set before starting ResolveAI in production.');
const httpServer=createServer();
const io=new Server(httpServer,{cors:{origin:process.env.CLIENT_URL?.split(',')??['http://localhost:5173'],methods:['GET','POST'],credentials:true}});
attachSocket(io);
httpServer.on('request',createApp(io));

connectDatabase().then(()=>httpServer.listen(port,()=>console.log(`ResolveAI API listening on http://localhost:${port}`))).catch((error)=>{console.error('Could not connect to MongoDB:',error);process.exit(1);});

