import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { StatusBar } from 'expo-status-bar';
import { Text } from 'react-native';
import WiredScopeScreen from './src/lib/wiring';
import MapScreen from './src/screens/MapScreen';
import Map3DScreen from './src/screens/Map3DScreen';
import WaypointsScreen from './src/screens/WaypointsScreen';
import OfflineScreen from './src/screens/OfflineScreen';

const Tab = createBottomTabNavigator();

export default function App() {
  return (
    <NavigationContainer>
      <StatusBar style="light" />
      <Tab.Navigator
        screenOptions={{
          tabBarStyle: {
            backgroundColor: '#1a1a1a',
            borderTopColor: '#333',
          },
          tabBarActiveTintColor: '#64b5f6',
          tabBarInactiveTintColor: '#999',
          headerStyle: {
            backgroundColor: '#1a1a1a',
            borderBottomColor: '#333',
          },
          headerTintColor: '#fff',
          headerTitleStyle: {
            fontWeight: '600',
          },
        }}
      >
        <Tab.Screen
          name="Scope"
          component={WiredScopeScreen}
          options={{
            tabBarLabel: 'Scope',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>🔭</Text>,
            title: 'Sheikah Scope',
          }}
        />
        <Tab.Screen
          name="Map"
          component={MapScreen}
          options={{
            tabBarLabel: 'Map',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>🗺️</Text>,
            title: 'Map',
          }}
        />
        <Tab.Screen
          name="Waypoints"
          component={WaypointsScreen}
          options={{
            tabBarLabel: 'Pins',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📍</Text>,
            title: 'Waypoints',
          }}
        />
        <Tab.Screen
          name="3D"
          component={Map3DScreen}
          options={{
            tabBarLabel: '3D',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>⛰️</Text>,
            title: '3D Terrain',
          }}
        />
        <Tab.Screen
          name="Offline"
          component={OfflineScreen}
          options={{
            tabBarLabel: 'Offline',
            tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📦</Text>,
            title: 'Offline',
          }}
        />
      </Tab.Navigator>
    </NavigationContainer>
  );
}
